/**
 * P3-08 feature coverage: Local Mode with the network down (spec 5.8.2, Part
 * 15). Real Router, real adapters, real routes, behind a `fetch` that fails for
 * every non-loopback host the way an offline machine does. Proves the core
 * keeps working on the local model, gated features say why, and nothing ever
 * reaches for the cloud — even with a cloud connection configured.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { Capability, ProviderConnection } from '@jarvis/contracts';
import { GeminiAdapter, OpenAiCompatibleAdapter, Router } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
const LOCAL = '127.0.0.1:8080';

let store: MemoryStore;
let server: Server;
let base: string;
/** Every outbound host:path the adapters attempted. */
const attempted: string[] = [];
let localUp = true;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const sse = (lines: string[]) => new Response(lines.map((d) => `data: ${d}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });

/** Offline machine: only loopback answers; everything else fails like a dead network. */
const offlineFetch: typeof fetch = async (input) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(url);
  attempted.push(u.host + u.pathname);
  if (u.host !== LOCAL || !localUp) throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
  if (u.pathname === '/v1/models') return json({ data: [{ id: 'qwen3:14b' }] });
  if (u.pathname === '/v1/chat/completions') {
    return sse([
      '{"id":"c","model":"qwen3:14b","choices":[{"index":0,"delta":{"content":"Offline and fine."},"finish_reason":null}]}',
      '{"id":"c","model":"qwen3:14b","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
      '[DONE]',
    ]);
  }
  throw new Error(`unexpected local path: ${u.pathname}`);
};

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

async function chat(text: string) {
  let ws = (await api('GET', '/api/v1/workspaces')).body;
  if (ws.length === 0) { await api('POST', '/api/v1/workspaces', { name: 'Personal', type: 'personal' }); ws = (await api('GET', '/api/v1/workspaces')).body; }
  const conversationId = (await api('POST', '/api/v1/conversations', { workspaceId: ws[0].id })).body.id as string;
  const res = await fetch(`${base}/api/v1/conversations/${conversationId}/messages`, {
    method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ text }),
  });
  const raw = await res.text();
  return raw.split('\n\n').filter(Boolean).map((block) => ({ event: /^event: (.*)$/m.exec(block)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!) }));
}

async function connect(providerId: 'llamacpp' | 'google-gemini', modelId: string, capabilities: Capability[]) {
  const isLocal = providerId === 'llamacpp';
  const r = await api('POST', '/api/v1/providers/connections', {
    providerId, label: `${providerId} 1`,
    connectionType: isLocal ? 'local_endpoint' : 'api',
    locality: isLocal ? 'local_machine' : 'cloud_provider',
    billing: isLocal ? 'self_hosted' : 'free', ...(isLocal ? {} : { apiKey: 'key-gemini' }),
  });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
  await store.replaceModels('', r.body.id, [{ modelId, capabilities, contextWindow: 100000 }]);
}

function adapterFor(c: ProviderConnection) {
  return c.providerId === 'llamacpp'
    ? new OpenAiCompatibleAdapter({ providerId: 'llamacpp', baseUrl: `http://${LOCAL}/v1/`, fetch: offlineFetch })
    : new GeminiAdapter({ apiKey: store.creds.get(c.id)!, fetch: offlineFetch });
}

before(async () => {
  store = new MemoryStore();
  const router = new Router({ adapterFor: async (c) => adapterFor(c), recorder: { record: () => {} }, sleep: async () => {} });
  const services: Services = {
    store, router, adapters: { create: (c) => adapterFor(c) },
    environment: { online: false, voiceReady: false },
  };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
  // A cloud connection exists (the user normally runs Free Mode) — Local Mode must ignore it.
  await connect('google-gemini', 'gemini-3.8-flash', ['text', 'streaming', 'vision', 'reasoning', 'tool_calling', 'embeddings']);
  // The resident local model: chat + embeddings, no vision.
  await connect('llamacpp', 'qwen3:14b', ['text', 'streaming', 'embeddings']);
  await api('PATCH', '/api/v1/ai/settings', { globalMode: 'local' });
});

after(() => server.close());

describe('Local Mode with the network down', () => {
  it('chat streams a reply from the local model and never attempts a cloud host', async () => {
    attempted.length = 0;
    const events = await chat('are you there?');

    const routing = events.find((e) => e.event === 'routing');
    assert.ok(routing, JSON.stringify(events));
    assert.equal(routing.data.mode, 'local');
    assert.equal(routing.data.providerId, 'llamacpp');
    assert.equal(events.filter((e) => e.event === 'delta').map((e) => e.data.text).join(''), 'Offline and fine.');
    assert.ok(events.some((e) => e.event === 'done'));
    assert.ok(attempted.length > 0 && attempted.every((h) => h.startsWith(LOCAL)), `only loopback: ${attempted.join(', ')}`);
  });

  it('coverage keeps the core available and explains every feature it cannot offer', async () => {
    const r = await api('GET', '/api/v1/ai/coverage');
    assert.equal(r.status, 200);
    assert.equal(r.body.mode, 'local');
    const f = (id: string) => r.body.features.find((x: { id: string }) => x.id === id);

    for (const id of ['chat', 'memory', 'tasks', 'conversation_history', 'files', 'scheduler']) {
      assert.equal(f(id).status, 'available', `core feature ${id} works offline`);
    }
    // The cloud connection's vision does not count in Local Mode: gated, with what would enable it.
    assert.equal(f('image_understanding').status, 'gated');
    assert.match(f('image_understanding').reason, /vision/i);
    assert.match(f('image_understanding').enabledBy, /local vision model/i);
    // Network-only features are disabled because we're offline, and say so.
    assert.equal(f('web_research').status, 'disabled');
    assert.match(f('web_research').reason, /offline/i);
    assert.equal(f('cloud_voice').status, 'disabled');
    assert.match(f('cloud_voice').reason, /Local Mode/);

    // Every non-available feature carries a reason; none promises a cloud fallback.
    for (const x of r.body.features.filter((x: { status: string }) => x.status !== 'available')) {
      assert.ok(x.reason && x.reason.length > 0, `${x.id} has a reason`);
      assert.doesNotMatch(x.reason, /using the cloud|sent to the cloud instead|falling back/i);
    }
    assert.equal(r.body.available, r.body.features.filter((x: { status: string }) => x.status === 'available').length);
  });

  it('if the local model server is also down, chat fails with a clear error instead of reaching for the cloud', async () => {
    localUp = false;
    attempted.length = 0;
    try {
      const events = await chat('still there?');
      assert.ok(!events.some((e) => e.event === 'done'), 'no reply was fabricated');
      const failure = events.find((e) => e.event === 'error' || e.event === 'pause');
      assert.ok(failure, `a clear failure event: ${JSON.stringify(events)}`);
      assert.ok(attempted.every((h) => h.startsWith(LOCAL)), `no cloud attempt: ${attempted.join(', ')}`);
    } finally {
      localUp = true;
    }
  });

  it('the quick connection check (probe: none) never generates, so it cannot wake a local model', async () => {
    const conns = (await api('GET', '/api/v1/providers/connections')).body as { id: string; providerId: string }[];
    const local = conns.find((c) => c.providerId === 'llamacpp')!;
    attempted.length = 0;
    const r = await api('POST', `/api/v1/providers/connections/${local.id}/validate`, { probe: 'none' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(attempted.length > 0, 'it did check the server');
    assert.equal(attempted.some((a) => a.includes('chat/completions')), false, `no generation: ${attempted.join(', ')}`);
  });
});
