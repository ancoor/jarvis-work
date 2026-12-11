/**
 * P1-11 backend API: real HTTP over loopback, in-memory store, fake adapters.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { ProviderError, type GenerateRequest, type ProviderAdapter, type StreamEvent } from '@jarvis/contracts';
import { Router, type RoutingRecord } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { AdapterFactory, Services } from '../src/services.ts';

const TOKEN = 'test-token-123';
let server: Server;
let base: string;
let store: MemoryStore;
let records: RoutingRecord[];
let adapterCalls: { providerId: string; apiKey?: string; baseUrl?: string }[];
let behaviour: 'ok' | 'quota' | 'auth';

const fakeAdapters: AdapterFactory = {
  create(connection, opts): ProviderAdapter {
    adapterCalls.push({ providerId: connection.providerId, ...(opts.apiKey ? { apiKey: opts.apiKey } : {}), ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}) });
    const fail = (cls: 'quota_exhausted' | 'authentication_failure') => new ProviderError(`${connection.providerId} ${cls}`, cls, { providerId: connection.providerId });
    return {
      providerId: connection.providerId,
      supportedCapabilities: ['text', 'streaming'],
      async validateConnection() { return behaviour === 'auth' ? { ok: false, checkedAt: '', error: 'authentication_failure', message: 'bad key' } : { ok: true, checkedAt: '', latencyMs: 3 }; },
      async listModels() { return [{ modelId: `${connection.providerId}-model`, capabilities: ['text', 'streaming'], contextWindow: 8000 }]; },
      async generate(r: GenerateRequest) {
        if (behaviour === 'quota') throw fail('quota_exhausted');
        return { text: 'ready', toolCalls: [], stopReason: 'end_turn', modelId: r.modelId, usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } };
      },
      async *stream(r: GenerateRequest): AsyncIterable<StreamEvent> {
        if (behaviour === 'quota') throw fail('quota_exhausted');
        const last = r.messages.at(-1)!;
        const userText = typeof last.content === 'string' ? last.content : (last.content[0] as { text: string }).text;
        for (const w of ['Hello', ' from ', connection.providerId]) yield { type: 'text_delta', text: w };
        yield { type: 'done', response: { text: `Hello from ${connection.providerId}`, toolCalls: [], stopReason: 'end_turn', modelId: r.modelId, usage: { inputTokens: userText.length, outputTokens: 3, cacheWriteTokens: 0, cacheReadTokens: 0 } } };
      },
      classifyError(e) { return e instanceof ProviderError ? e.classification : 'network_failure'; },
    };
  },
};

async function api(method: string, path: string, body?: unknown, token: string | null = TOKEN) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined, headers: res.headers };
}

async function sse(path: string, body: unknown): Promise<{ event: string; data: any }[]> {
  const res = await fetch(base + path, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const text = await res.text();
  return text.split('\n\n').filter(Boolean).map((block) => {
    const ev = /^event: (.*)$/m.exec(block)![1]!;
    const data = JSON.parse(/^data: (.*)$/m.exec(block)![1]!);
    return { event: ev, data };
  });
}

before(async () => {
  store = new MemoryStore();
  records = [];
  adapterCalls = [];
  behaviour = 'ok';
  const router = new Router({
    adapterFor: async (c) => {
      const entry = store.catalogMap.get(c.providerId)!;
      const apiKey = store.creds.get(c.id);
      return fakeAdapters.create(c, { adapter: entry.adapter, ...(apiKey ? { apiKey } : {}) });
    },
    recorder: { record: (r) => { records.push(r); } },
    sleep: async () => {},
  });
  const services: Services = { store, router, adapters: fakeAdapters };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

after(() => { server.close(); });

describe('auth and health', () => {
  it('health is public and reports setup state', async () => {
    const r = await api('GET', '/api/v1/health', undefined, null);
    assert.equal(r.status, 200);
    assert.equal(r.body.setup, false);
  });
  it('every other route requires the per-install token', async () => {
    assert.equal((await api('GET', '/api/v1/me', undefined, null)).status, 401);
    assert.equal((await api('GET', '/api/v1/me', undefined, 'wrong')).status, 401);
  });
  it('unknown routes 404, wrong method 405', async () => {
    assert.equal((await api('GET', '/api/v1/nope')).status, 404);
    assert.equal((await api('DELETE', '/api/v1/health')).status, 405);
  });
});

describe('setup and settings', () => {
  it('requires setup before use, then creates the owner once', async () => {
    assert.equal((await api('GET', '/api/v1/me')).status, 409);
    const r = await api('POST', '/api/v1/setup', { displayName: 'Ancoor', timeZone: 'Asia/Kolkata' });
    assert.equal(r.status, 201);
    assert.equal(r.body.displayName, 'Ancoor');
    assert.equal((await api('POST', '/api/v1/setup', { displayName: 'again' })).status, 409);
    assert.equal((await api('GET', '/api/v1/me')).body.timeZone, 'Asia/Kolkata');
  });

  it('reads and validates AI settings', async () => {
    assert.equal((await api('GET', '/api/v1/ai/settings')).body.globalMode, 'free');
    assert.equal((await api('PATCH', '/api/v1/ai/settings', { globalMode: 'premium' })).status, 400);
    const r = await api('PATCH', '/api/v1/ai/settings', { globalMode: 'paid', localEscalation: 'ask_per_request' });
    assert.equal(r.status, 200);
    assert.equal(r.body.globalMode, 'paid');
    await api('PATCH', '/api/v1/ai/settings', { globalMode: 'free', localEscalation: 'off' });
  });
});

describe('provider connections', () => {
  let geminiId: string;

  it('lists the catalog', async () => {
    const r = await api('GET', '/api/v1/providers/catalog');
    assert.ok(r.body.some((p: any) => p.providerId === 'google-gemini' && p.sameProviderAccountFallback === 'prohibited'));
  });

  it('creates an API connection and never echoes the key', async () => {
    const r = await api('POST', '/api/v1/providers/connections', { providerId: 'google-gemini', label: 'Gemini A', connectionType: 'api', locality: 'cloud_provider', billing: 'free', apiKey: 'AIza-SECRET' });
    assert.equal(r.status, 201);
    geminiId = r.body.id;
    const list = await api('GET', '/api/v1/providers/connections');
    assert.ok(!JSON.stringify(list.body).includes('SECRET'));
    assert.equal(list.body[0].label, 'Gemini A');
  });

  it('rejects an api connection without a key, a hosted endpoint labelled self_hosted, and unknown providers', async () => {
    assert.equal((await api('POST', '/api/v1/providers/connections', { providerId: 'google-gemini', label: 'x', connectionType: 'api', locality: 'cloud_provider', billing: 'free' })).status, 400);
    assert.equal((await api('POST', '/api/v1/providers/connections', { providerId: 'llamacpp', label: 'x', connectionType: 'local_endpoint', locality: 'third_party_hosted', billing: 'self_hosted' })).status, 400);
    assert.equal((await api('POST', '/api/v1/providers/connections', { providerId: 'nope', label: 'x', connectionType: 'api', locality: 'cloud_provider', billing: 'free', apiKey: 'k' })).status, 400);
  });

  it('validates the connection with the stored credential and discovers models', async () => {
    adapterCalls = [];
    const r = await api('POST', `/api/v1/providers/connections/${geminiId}/validate`);
    assert.equal(r.status, 200);
    assert.equal(r.body.health.ok, true);
    assert.deepEqual(r.body.models.map((m: any) => m.modelId), ['google-gemini-model']);
    assert.equal(adapterCalls[0]!.apiKey, 'AIza-SECRET', 'credential resolved for the adapter only');
    // New models are probed (spec 5.4 capability discovery) and become active with verified capabilities.
    assert.deepEqual(r.body.probed, ['google-gemini-model']);
    assert.equal(r.body.models[0].status, 'active');
    assert.ok(r.body.models[0].verified.includes('text'));
    const list = await api('GET', '/api/v1/providers/connections');
    assert.equal(list.body[0].models.length, 1);
  });

  it('a connection that answers but cannot chat (e.g. no API credit) is reported unhealthy, with the reason', async () => {
    behaviour = 'quota';
    try {
      const r = await api('POST', `/api/v1/providers/connections/${geminiId}/validate`);
      assert.equal(r.status, 200);
      assert.equal(r.body.health.ok, false);
      assert.equal(r.body.health.error, 'quota_exhausted');
      assert.match(r.body.health.message, /quota/i);
      const list = await api('GET', '/api/v1/providers/connections');
      assert.equal(list.body.find((c: { id: string }) => c.id === geminiId).healthy, false);
    } finally {
      behaviour = 'ok';
    }
    const ok = await api('POST', `/api/v1/providers/connections/${geminiId}/validate`);
    assert.equal(ok.body.health.ok, true, 'healthy again once chatting works');
  });

  it('does not re-probe active models on the next validate unless asked', async () => {
    const r1 = await api('POST', `/api/v1/providers/connections/${geminiId}/validate`);
    assert.deepEqual(r1.body.probed, []);
    const r2 = await api('POST', `/api/v1/providers/connections/${geminiId}/validate`, { probe: 'all' });
    assert.deepEqual(r2.body.probed, ['google-gemini-model']);
  });

  it('sets and clears per-model pricing', async () => {
    const put = await api('PUT', `/api/v1/providers/connections/${geminiId}/models/google-gemini-model/pricing`, { inputPerMTok: 0.1, outputPerMTok: 0.4 });
    assert.equal(put.status, 200);
    assert.deepEqual(store.prices.get('google-gemini-model'), { inputPerMTok: 0.1, outputPerMTok: 0.4 });
    const bad = await api('PUT', `/api/v1/providers/connections/${geminiId}/models/google-gemini-model/pricing`, { inputPerMTok: 'x' });
    assert.equal(bad.status, 400);
    await api('DELETE', `/api/v1/providers/connections/${geminiId}/models/google-gemini-model/pricing`);
    assert.equal(store.prices.has('google-gemini-model'), false);
  });

  it('records unhealthy state when validation fails', async () => {
    behaviour = 'auth';
    const r = await api('POST', `/api/v1/providers/connections/${geminiId}/validate`);
    assert.equal(r.body.health.ok, false);
    assert.equal((await api('GET', '/api/v1/providers/connections')).body[0].healthy, false);
    behaviour = 'ok';
    await api('POST', `/api/v1/providers/connections/${geminiId}/validate`);
  });

  it('tests a model on an explicit connection', async () => {
    const r = await api('POST', `/api/v1/providers/connections/${geminiId}/test`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.text, 'ready');
  });

  it('updates assignment, priority and enabled; deletes', async () => {
    const wsId = (await api('POST', '/api/v1/workspaces', { name: 'Side Project', type: 'custom' })).body.id;
    const r = await api('PATCH', `/api/v1/providers/connections/${geminiId}`, { assignment: { workspaceIds: [wsId] }, priority: 1 });
    assert.deepEqual(r.body.assignment, { workspaceIds: [wsId] });
    assert.equal(r.body.priority, 1);
    const tmp = (await api('POST', '/api/v1/providers/connections', { providerId: 'anthropic', label: 'tmp', connectionType: 'api', locality: 'cloud_provider', billing: 'paid', apiKey: 'k' })).body.id;
    assert.equal((await api('DELETE', `/api/v1/providers/connections/${tmp}`)).status, 204);
    assert.ok(!(await api('GET', '/api/v1/providers/connections')).body.some((c: any) => c.id === tmp));
    await api('PATCH', `/api/v1/providers/connections/${geminiId}`, { assignment: null });
  });
});

describe('chat', () => {
  let wsId: string;
  let convId: string;

  it('creates a workspace and a conversation', async () => {
    wsId = (await api('POST', '/api/v1/workspaces', { name: 'Personal', type: 'personal' })).body.id;
    const r = await api('POST', '/api/v1/conversations', { workspaceId: wsId, title: 'first' });
    assert.equal(r.status, 201);
    convId = r.body.id;
    assert.equal((await api('POST', '/api/v1/conversations', { workspaceId: 'missing' })).status, 404);
  });

  it('streams a reply over SSE, routes in Free Mode, stores both messages and a routing record', async () => {
    records = [];
    const events = await sse(`/api/v1/conversations/${convId}/messages`, { text: 'hi there' });
    const deltas = events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
    assert.equal(deltas, 'Hello from google-gemini');
    const routing = events.find((e) => e.event === 'routing')!;
    assert.equal(routing.data.providerId, 'google-gemini');
    assert.equal(routing.data.mode, 'free');
    const done = events.at(-1)!;
    assert.equal(done.event, 'done');
    assert.equal(done.data.usage.inputTokens, 'hi there'.length);

    const msgs = (await api('GET', `/api/v1/conversations/${convId}/messages`)).body;
    assert.deepEqual(msgs.map((m: any) => m.role), ['user', 'assistant']);
    assert.equal(msgs[1].content[0].text, 'Hello from google-gemini');
    assert.equal(records.length, 1);
    assert.equal(records[0]!.outcome, 'ok');
  });

  it('follows the active model: a mode change applies to the very next message of the same chat', async () => {
    await api('PATCH', '/api/v1/ai/settings', { globalMode: 'paid' });
    const events = await sse(`/api/v1/conversations/${convId}/messages`, { text: 'still free?' });
    // No paid connection exists here, so the chat pauses instead of quietly staying on the old mode.
    assert.ok(events.find((e) => e.event === 'pause'), 'the chat follows the new mode');
    assert.ok(!events.find((e) => e.event === 'routing'));
    await api('PATCH', '/api/v1/ai/settings', { globalMode: 'free' });
    const again = await sse(`/api/v1/conversations/${convId}/messages`, { text: 'free again' });
    assert.equal(again.find((e) => e.event === 'routing')!.data.mode, 'free');
  });

  it('sends a pause event with options when every eligible connection is exhausted', async () => {
    behaviour = 'quota';
    const c2 = await api('POST', '/api/v1/conversations', { workspaceId: wsId });
    const events = await sse(`/api/v1/conversations/${c2.body.id}/messages`, { text: 'hi' });
    const pause = events.find((e) => e.event === 'pause')!;
    assert.ok(pause, 'expected a pause event');
    assert.equal(pause.data.reason, 'no_eligible_connection');
    assert.ok(pause.data.options.includes('switch_task_to_paid'));
    assert.equal(pause.data.cause.classification, 'quota_exhausted', 'the pause says what the provider reported');
    behaviour = 'ok';
  });

  it('rejects messages without text', async () => {
    assert.equal((await api('POST', `/api/v1/conversations/${convId}/messages`, {})).status, 400);
  });
});
