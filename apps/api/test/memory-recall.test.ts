/**
 * P2-09 feature coverage: a fact stated in one turn is recalled into the model
 * request for the next. Exercises the real chat route + buildContext + a real
 * MemoryService/MemoryExtractor on an in-memory repo and a toy embedder, with a
 * spy adapter so we can see the system prompt the model actually received.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { GenerateRequest, ProviderConnection, StreamEvent } from '@jarvis/contracts';
import { Router } from '@jarvis/ai-provider-manager';
import { MemoryExtractor, MemoryService } from '@jarvis/memory';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryChat } from '../src/memory-chat.ts';
import { MemoryStore } from './memory-store.ts';
import { FakeMemoryRepo, toyEmbedder } from '../../../modules/memory/test/fakes.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
let store: MemoryStore;
let server: Server;
let base: string;
let systemPromptsSeen: string[];
let services_memory: MemoryChat;

/** Adapter that streams a fixed reply and records the system prompt it was given. */
function spyAdapter() {
  return {
    providerId: 'llamacpp',
    supportedCapabilities: ['text', 'streaming', 'structured_output'] as const,
    async validateConnection() { return { ok: true, checkedAt: '' }; },
    async listModels() { return []; },
    async generate(req: GenerateRequest) {
      // Used by the extractor (structured output): return one memory about the user's DB.
      if (req.outputSchema) {
        return { text: JSON.stringify({ memories: [{ category: 'professional_context', subject: 'database', content: 'The user uses Postgres as their database', confidence: 0.9 }] }), toolCalls: [], stopReason: 'end_turn' as const, modelId: 'toy', usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } };
      }
      return { text: 'ok', toolCalls: [], stopReason: 'end_turn' as const, modelId: 'toy', usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } };
    },
    async *stream(req: GenerateRequest): AsyncIterable<StreamEvent> {
      systemPromptsSeen.push(req.system ?? '');
      yield { type: 'text_delta', text: 'ack' };
      yield { type: 'done', response: { text: 'ack', toolCalls: [], stopReason: 'end_turn', modelId: 'toy', usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } } };
    },
    classifyError() { return 'network_failure' as const; },
  };
}

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}
async function chat(conversationId: string, text: string) {
  const res = await fetch(`${base}/api/v1/conversations/${conversationId}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  await res.text();
}

before(async () => {
  store = new MemoryStore();
  systemPromptsSeen = [];
  const adapter = spyAdapter();
  const router = new Router({ adapterFor: async () => adapter as never, recorder: { record: () => {} }, sleep: async () => {} });

  // Real memory stack on an in-memory repo + toy embedder; extractor routes through the same router.
  const now = () => Date.parse('2026-11-18T00:00:00Z');
  const memService = new MemoryService({ repo: new FakeMemoryRepo(), embedder: toyEmbedder(), now });
  const extractor = new MemoryExtractor({
    memory: memService,
    generate: async () => { const r = await adapter.generate({ modelId: 'toy', messages: [], outputSchema: {} } as GenerateRequest); return { structured: JSON.parse(r.text) }; },
  });
  const memory = new MemoryChat({ memory: memService, extractor });
  services_memory = memory;

  const services: Services = { store, router, adapters: { create: () => { throw new Error('unused'); } }, memory };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'Asia/Kolkata' });
  await api('PATCH', '/api/v1/ai/settings', { globalMode: 'local' });
  await api('POST', '/api/v1/providers/connections', { providerId: 'llamacpp', label: 'ollama 1', connectionType: 'local_endpoint', locality: 'local_machine', billing: 'self_hosted' });
  const conns = (await api('GET', '/api/v1/providers/connections')).body;
  await store.replaceModels('', conns[0].id, [{ modelId: 'qwen3:14b', capabilities: ['text', 'streaming', 'structured_output'], contextWindow: 40000 }]);
});

after(() => server.close());

describe('memory recall in chat', () => {
  it('recalls a fact from an earlier turn into the next turn\'s system prompt', async () => {
    const ws = (await api('GET', '/api/v1/workspaces')).body[0] ?? (await api('POST', '/api/v1/workspaces', { name: 'Personal', type: 'personal' })).body;
    const workspaceId = ws.id ?? ws;

    // Turn 1: state a fact. Capture runs after the reply and stores it as a memory.
    const c1 = (await api('POST', '/api/v1/conversations', { workspaceId })).body.id;
    await chat(c1, 'For my projects I use Postgres as the database.');
    await (services_memory as { whenIdle(): Promise<void> }).whenIdle();

    // Turn 2 in a fresh conversation (same workspace): ask something that should recall it.
    const c2 = (await api('POST', '/api/v1/conversations', { workspaceId })).body.id;
    systemPromptsSeen = [];
    await chat(c2, 'Which database do I use?');

    const prompt = systemPromptsSeen.at(-1) ?? '';
    assert.match(prompt, /Postgres/, 'the recalled memory was injected into the system prompt');
    assert.match(prompt, /Relevant memory/, 'memory section present');
  });

  it('still answers when nothing relevant is in memory (no memory section)', async () => {
    const ws = (await api('GET', '/api/v1/workspaces')).body[0];
    const c = (await api('POST', '/api/v1/conversations', { workspaceId: ws.id })).body.id;
    systemPromptsSeen = [];
    await chat(c, 'Tell me a completely unrelated xylophone fact.');
    assert.equal(systemPromptsSeen.length, 1, 'chat worked');
  });
});
