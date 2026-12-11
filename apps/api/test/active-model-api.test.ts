/**
 * The owner's one active model through the API (docs/architecture/active-model.md): one setting that every chat follows, rules that
 * outrank it, the quiet "switched" line, and the models list the one control is built from.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { GenerateRequest, GenerateResponse, ProviderAdapter, StreamEvent } from '@jarvis/contracts';
import { Router } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { CONTINUE_NOTE } from '../src/continuity.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
let store: MemoryStore;
let server: Server;
let base: string;
let workspaceId: string;
let localWorkspaceId: string;
const used: string[] = [];
const systems: string[] = [];
const ids: Record<string, string> = {};
let budgetAllows = true;

function adapter(providerId: string): ProviderAdapter {
  const reply = (r: GenerateRequest): GenerateResponse => ({ text: `${providerId}:${r.modelId}`, toolCalls: [], stopReason: 'end_turn', modelId: r.modelId, usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } });
  return {
    providerId,
    supportedCapabilities: ['text', 'streaming'],
    async validateConnection() { return { ok: true, checkedAt: '' }; },
    async listModels() { return []; },
    async generate(r) { used.push(`${providerId}:${r.modelId}`); systems.push(r.system ?? ''); return reply(r); },
    async *stream(r): AsyncIterable<StreamEvent> {
      used.push(`${providerId}:${r.modelId}`);
      systems.push(r.system ?? '');
      const res = reply(r);
      yield { type: 'text_delta', text: res.text };
      yield { type: 'done', response: res };
    },
    classifyError() { return 'network_failure'; },
  };
}

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

interface Ev { event: string; data: any }
async function chat(conversationId: string, body: Record<string, unknown> | string): Promise<Ev[]> {
  const res = await fetch(`${base}/api/v1/conversations/${conversationId}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(typeof body === 'string' ? { text: body } : body) });
  const text = await res.text();
  return text.split('\n\n').filter(Boolean).map((block) => ({ event: /^event: (.*)$/m.exec(block)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!) }));
}
const conversation = async (ws = workspaceId) => (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;

before(async () => {
  store = new MemoryStore();
  const router = new Router({
    adapterFor: async (c) => adapter(c.providerId), recorder: { record: () => {} }, sleep: async () => {},
    budget: { check: async () => (budgetAllows ? { allow: true } : { allow: false, reason: 'monthly_budget_exhausted' }) },
  });
  const services: Services = { store, router, adapters: { create: () => { throw new Error('unused'); } } };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'], log: () => {} });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
  workspaceId = (await api('POST', '/api/v1/workspaces', { name: 'Personal', type: 'personal' })).body.id;
  localWorkspaceId = (await api('POST', '/api/v1/workspaces', { name: 'Private notes', type: 'custom', localOnly: true })).body.id;

  const add = async (key: string, providerId: string, billing: string, local: boolean, models: { id: string; window: number; caps?: string[] }[]) => {
    const r = await api('POST', '/api/v1/providers/connections', {
      providerId, label: key, connectionType: local ? 'local_endpoint' : 'api', locality: local ? 'local_machine' : 'cloud_provider', billing, ...(local ? {} : { apiKey: `k-${key}` }),
    });
    ids[key] = r.body.id;
    await store.replaceModels('', r.body.id, [
      ...models.map((m) => ({ modelId: m.id, capabilities: (m.caps ?? ['text', 'streaming']) as never, contextWindow: m.window })),
      { modelId: `${key}-embedder`, capabilities: ['embeddings'] as never, contextWindow: 8000 }, // not a chat model
    ]);
  };
  await add('Ollama', 'llamacpp', 'self_hosted', true, [{ id: 'qwen3:4b-instruct', window: 4096 }, { id: 'gemma-3-4b-it', window: 8192 }]);
  await add('ChatGPT', 'google-gemini', 'free', false, [{ id: 'gpt-5-mini', window: 128_000 }]);
  await add('Claude', 'anthropic', 'paid', false, [{ id: 'claude-sonnet-5', window: 200_000 }]);
  await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: null });
});

after(() => { server.closeAllConnections(); server.close(); });

describe('GET and PUT /ai/active', () => {
  it('reports the choice, its health, a plain label and a revision', async () => {
    const r = await api('GET', '/api/v1/ai/active');
    assert.equal(r.status, 200);
    assert.equal(r.body.mode, 'free');
    assert.equal(r.body.pin, null);
    assert.equal(r.body.label, 'Free models');
    assert.equal(r.body.state, 'ok');
    assert.equal(typeof r.body.rev, 'number');
  });

  it('choosing a model sets mode and model together, bumps the revision, and names it plainly', async () => {
    const before = (await api('GET', '/api/v1/ai/active')).body.rev;
    const r = await api('PUT', '/api/v1/ai/active', { mode: 'local', pin: { connectionId: ids['Ollama'], modelId: 'qwen3:4b-instruct' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.pin, { connectionId: ids['Ollama'], modelId: 'qwen3:4b-instruct' });
    assert.equal(r.body.mode, 'local');
    assert.equal(r.body.label, 'Qwen3 4B · this computer');
    assert.equal(r.body.rev, before + 1);
    assert.deepEqual((await api('GET', '/api/v1/ai/settings')).body.globalMode, 'local');
  });

  it('refuses a model that does not belong to the chosen kind, one the connection does not offer, and Smart with a model', async () => {
    const wrongMode = await api('PUT', '/api/v1/ai/active', { mode: 'local', pin: { connectionId: ids['ChatGPT'], modelId: 'gpt-5-mini' } });
    assert.equal(wrongMode.status, 409);
    assert.equal(wrongMode.body.error.code, 'not_eligible');
    assert.equal((await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: ids['ChatGPT'], modelId: 'nope' } })).status, 409);
    assert.equal((await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: ids['ChatGPT'], modelId: 'ChatGPT-embedder' } })).status, 409, 'an embedding model cannot hold a chat');
    assert.equal((await api('PUT', '/api/v1/ai/active', { mode: 'smart', pin: { connectionId: ids['ChatGPT'], modelId: 'gpt-5-mini' } })).status, 400);
    assert.equal((await api('PUT', '/api/v1/ai/active', { mode: 'turbo', pin: null })).status, 400);
  });

  it('the old PATCH of the mode still works and clears the chosen model', async () => {
    await api('PUT', '/api/v1/ai/active', { mode: 'local', pin: { connectionId: ids['Ollama'], modelId: 'gemma-3-4b-it' } });
    const r = await api('PATCH', '/api/v1/ai/settings', { globalMode: 'free' });
    assert.equal(r.status, 200);
    const a = (await api('GET', '/api/v1/ai/active')).body;
    assert.equal(a.mode, 'free');
    assert.equal(a.pin, null);
  });

  it('a deleted connection leaves the choice "missing" and everything carries on as Auto in the mode', async () => {
    const tmp = await api('POST', '/api/v1/providers/connections', { providerId: 'google-gemini', label: 'Temp', connectionType: 'api', locality: 'cloud_provider', billing: 'free', apiKey: 'k' });
    await store.replaceModels('', tmp.body.id, [{ modelId: 'tmp-model', capabilities: ['text', 'streaming'], contextWindow: 32_000 }]);
    await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: tmp.body.id, modelId: 'tmp-model' } });
    await api('DELETE', `/api/v1/providers/connections/${tmp.body.id}`);
    const a = (await api('GET', '/api/v1/ai/active')).body;
    assert.equal(a.state, 'missing');
    assert.equal(a.pin, null);
    used.length = 0;
    const events = await chat(await conversation(), 'hello');
    assert.ok(events.some((e) => e.event === 'done'), 'the chat still answers, in the mode');
    await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: null });
  });
});

describe('GET /ai/models', () => {
  it('lists every chat model with plain names, memory size, health and whether it may be used here', async () => {
    const r = await api('GET', `/api/v1/ai/models?workspaceId=${workspaceId}`);
    const rows = r.body.models.map((m: any) => `${m.mode}|${m.label}|${m.modelId}`).sort();
    assert.deepEqual(rows, ['free|ChatGPT|gpt-5-mini', 'local|Ollama|gemma-3-4b-it', 'local|Ollama|qwen3:4b-instruct', 'paid|Claude|claude-sonnet-5']);
    const q = r.body.models.find((m: any) => m.modelId === 'qwen3:4b-instruct');
    assert.equal(q.displayName, 'Qwen3 4B');
    assert.equal(q.contextWindow, 4096);
    assert.equal(q.healthy, true);
    assert.deepEqual(q.allowedHere, { ok: true });
  });

  it('in a local-only workspace every cloud model says why it will not be used', async () => {
    const r = await api('GET', `/api/v1/ai/models?workspaceId=${localWorkspaceId}`);
    for (const m of r.body.models) {
      if (m.mode === 'local') assert.equal(m.allowedHere.ok, true);
      else assert.deepEqual(m.allowedHere, { ok: false, reason: 'local_only' });
    }
  });
});

describe('every chat follows the active model', () => {
  it('a switch applies to the next message of an existing chat, and the new choice is used', async () => {
    const c = await conversation();
    await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: ids['ChatGPT'], modelId: 'gpt-5-mini' } });
    used.length = 0;
    await chat(c, 'first');
    assert.deepEqual(used, ['google-gemini:gpt-5-mini']);
    await api('PUT', '/api/v1/ai/active', { mode: 'local', pin: { connectionId: ids['Ollama'], modelId: 'qwen3:4b-instruct' } });
    used.length = 0;
    await chat(c, 'second');
    assert.deepEqual(used, ['llamacpp:qwen3:4b-instruct']);
  });

  it('the old per-chat model endpoint is gone and a chat reports no model of its own', async () => {
    const c = await conversation();
    const put = await api('PUT', `/api/v1/conversations/${c}/model`, { auto: true });
    assert.equal(put.status, 410);
    assert.equal(put.body.error.code, 'use_active_model');
    const info = (await api('GET', `/api/v1/conversations/${c}`)).body;
    assert.equal(info.session, null);
    assert.equal(info.privateChat, false);
  });

  it('a Smart choice picks per message, as before', async () => {
    await api('PUT', '/api/v1/ai/active', { mode: 'smart', pin: null });
    const c = await conversation();
    const simple = (await chat(c, 'What are you doing?')).find((e) => e.event === 'routing')!.data;
    assert.equal(simple.mode, 'free');
    const complex = (await chat(c, 'Design a database schema for a library with loans and holds')).find((e) => e.event === 'routing')!.data;
    assert.equal(complex.mode, 'paid');
  });

  it('the answer records the model that wrote it and the routing event carries the revision', async () => {
    await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: ids['ChatGPT'], modelId: 'gpt-5-mini' } });
    const c = await conversation();
    const events = await chat(c, 'hi');
    assert.equal(typeof events.find((e) => e.event === 'routing')!.data.activeRev, 'number');
    const rows = (await api('GET', `/api/v1/conversations/${c}/messages`)).body;
    assert.equal(rows.at(-1).modelId, 'gpt-5-mini');
    assert.equal(rows.at(-1).role, 'assistant');
  });
});

describe('switching in the middle of a chat', () => {
  it('writes one marker, sends a switched event before the first word, and tells the new model to carry on exactly once', async () => {
    await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: ids['ChatGPT'], modelId: 'gpt-5-mini' } });
    const c = await conversation();
    systems.length = 0;
    const first = await chat(c, 'one');
    assert.ok(!first.some((e) => e.event === 'switched'), 'the first message has nothing to switch from');
    assert.ok(!systems[0]!.includes(CONTINUE_NOTE));

    await api('PUT', '/api/v1/ai/active', { mode: 'local', pin: { connectionId: ids['Ollama'], modelId: 'gemma-3-4b-it' } });
    systems.length = 0;
    const second = await chat(c, 'two');
    const names = second.map((e) => e.event);
    assert.ok(names.indexOf('switched') >= 0 && names.indexOf('switched') < names.indexOf('delta'), 'the line comes before the answer');
    assert.equal(second.find((e) => e.event === 'switched')!.data.toLabel, 'Gemma 3 4B');
    assert.ok(systems[0]!.includes(CONTINUE_NOTE), 'the new model is told to continue naturally');

    const rows = (await api('GET', `/api/v1/conversations/${c}/messages`)).body;
    const markers = rows.filter((m: any) => m.kind === 'model_changed');
    assert.equal(markers.length, 1);
    assert.equal(markers[0].role, 'system');
    assert.equal(markers[0].content[0].text, 'Switched to Gemma 3 4B. Continuing from where we were.');
    assert.equal(markers[0].meta.toModelId, 'gemma-3-4b-it');
    // The marker sits before the answer that came from the new model.
    const at = rows.findIndex((m: any) => m.kind === 'model_changed');
    assert.equal(rows[at + 1].modelId, 'gemma-3-4b-it');

    systems.length = 0;
    const third = await chat(c, 'three');
    assert.ok(!third.some((e) => e.event === 'switched'), 'no new line when nothing changed');
    assert.ok(!systems[0]!.includes(CONTINUE_NOTE), 'the continue note applies to the first request after a switch only');
    assert.equal((await api('GET', `/api/v1/conversations/${c}/messages`)).body.filter((m: any) => m.kind === 'model_changed').length, 1);
  });

  it('markers and the owner never leak into the prompt: the model sees only the conversation', async () => {
    const c = await conversation();
    await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: ids['ChatGPT'], modelId: 'gpt-5-mini' } });
    await chat(c, 'a');
    await api('PUT', '/api/v1/ai/active', { mode: 'local', pin: { connectionId: ids['Ollama'], modelId: 'qwen3:4b-instruct' } });
    await chat(c, 'b');
    const rows = (await api('GET', `/api/v1/conversations/${c}/messages`)).body;
    assert.equal(rows.filter((m: any) => m.role === 'system').length, 1);
  });
});

describe('rules that outrank the active model', () => {
  it('a local-only workspace reports "Using your local model here" and sends nothing to the cloud', async () => {
    await api('PUT', '/api/v1/ai/active', { mode: 'paid', pin: { connectionId: ids['Claude'], modelId: 'claude-sonnet-5' } });
    const a = (await api('GET', `/api/v1/ai/active?workspaceId=${localWorkspaceId}`)).body;
    assert.equal(a.effective.here, 'local_only');
    assert.equal(a.effective.note, 'Using your local model here');
    assert.equal(a.effective.mode, 'local');
    // The choice itself is untouched.
    assert.equal(a.mode, 'paid');
    assert.equal((await api('GET', `/api/v1/ai/active?workspaceId=${workspaceId}`)).body.effective.here, null);

    used.length = 0;
    const c = await conversation(localWorkspaceId);
    const events = await chat(c, 'secret');
    assert.ok(events.some((e) => e.event === 'done'));
    assert.ok(used.every((u) => u.startsWith('llamacpp:')), `only the local model was used (${used.join(', ')})`);
    assert.ok(events.some((e) => e.event === 'notice' && e.data.reason === 'local_only'));
  });

  it('a chat made in a local-only workspace is Private, and stays private until the owner allows cloud models', async () => {
    const c = await conversation(localWorkspaceId);
    assert.equal((await api('GET', `/api/v1/conversations/${c}`)).body.privateChat, true);
    const allow = await api('POST', `/api/v1/conversations/${c}/allow-cloud`);
    assert.equal(allow.body.privateChat, false);
    assert.equal(allow.body.workspaceStaysLocal, true, 'the workspace itself still never sends anything out');
    assert.equal((await api('GET', `/api/v1/conversations/${c}`)).body.privateChat, false);
  });

  it('a Private chat in an ordinary workspace uses the local model even when a paid model is chosen, until cloud is allowed', async () => {
    await api('PUT', '/api/v1/ai/active', { mode: 'paid', pin: { connectionId: ids['Claude'], modelId: 'claude-sonnet-5' } });
    const c = await conversation();
    await store.setConversationLocalOnly('', c, true);
    used.length = 0;
    await chat(c, 'private');
    assert.ok(used.every((u) => u.startsWith('llamacpp:')), used.join(', '));
    await api('POST', `/api/v1/conversations/${c}/allow-cloud`);
    used.length = 0;
    await chat(c, 'now cloud');
    assert.deepEqual(used, ['anthropic:claude-sonnet-5']);
  });

  it('a spending limit pauses a chosen paid model with a way out, and nothing is sent', async () => {
    await api('PUT', '/api/v1/ai/active', { mode: 'paid', pin: { connectionId: ids['Claude'], modelId: 'claude-sonnet-5' } });
    budgetAllows = false;
    try {
      assert.equal((await api('GET', `/api/v1/ai/active?workspaceId=${workspaceId}`)).body.state, 'budget_paused');
      used.length = 0;
      const events = await chat(await conversation(), 'costly');
      const pause = events.find((e) => e.event === 'pause')!;
      assert.equal(pause.data.reason, 'budget_exhausted');
      assert.ok(pause.data.options.includes('switch_task_to_free'));
      assert.ok(pause.data.options.includes('choose_model'));
      assert.deepEqual(used, []);
    } finally { budgetAllows = true; }
  });

  it('a chosen model that is down pauses chat with choices; "just this message" answers once without changing the choice', async () => {
    await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: ids['ChatGPT'], modelId: 'gpt-5-mini' } });
    await store.recordHealth('', ids['ChatGPT']!, { healthy: false });
    try {
      assert.equal((await api('GET', '/api/v1/ai/active')).body.state, 'unhealthy');
      const c = await conversation();
      const events = await chat(c, 'anyone there?');
      const pause = events.find((e) => e.event === 'pause')!;
      assert.ok(pause, 'chat does not substitute silently');
      assert.ok(pause.data.options.includes('try_auto_once') && pause.data.options.includes('choose_model'));
      // Nothing else is eligible in Free here, so even Auto has nothing; add a second free model to prove the one-off.
      const other = await api('POST', '/api/v1/providers/connections', { providerId: 'google-gemini', label: 'Other', connectionType: 'api', locality: 'cloud_provider', billing: 'free', apiKey: 'k' });
      await store.replaceModels('', other.body.id, [{ modelId: 'other-model', capabilities: ['text', 'streaming'], contextWindow: 16_000 }]);
      const once = await chat(c, { text: 'just this one', autoOnce: true });
      assert.ok(once.some((e) => e.event === 'done'));
      assert.equal(once.find((e) => e.event === 'routing')!.data.modelId, 'other-model');
      assert.equal((await api('GET', '/api/v1/ai/active')).body.pin.modelId, 'gpt-5-mini', 'the choice itself did not change');
      await api('DELETE', `/api/v1/providers/connections/${other.body.id}`);
    } finally { await store.recordHealth('', ids['ChatGPT']!, { healthy: true }); }
  });

  it('Settings can see which purposes are set aside for another connection', async () => {
    await api('PATCH', `/api/v1/providers/connections/${ids['ChatGPT']}`, { assignment: { purposes: ['research'] } });
    const a = (await api('GET', '/api/v1/ai/active')).body;
    assert.deepEqual(a.assignments.map((x: any) => [x.label, x.purposes.map((p: any) => p.label)]), [['ChatGPT', ['Research']]]);
    await api('PATCH', `/api/v1/providers/connections/${ids['ChatGPT']}`, { assignment: null });
  });
});
