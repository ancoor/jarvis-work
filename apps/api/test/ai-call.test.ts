/**
 * generateFor: the one door to a model. Every purpose follows the active model, says so when it could not, and nothing in the API
 * reaches the router any other way.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProviderError, type GenerateRequest, type GenerateResponse, type ProviderAdapter, type StreamEvent } from '@jarvis/contracts';
import { Router } from '@jarvis/ai-provider-manager';
import { createAiCaller, PURPOSES, PURPOSE_NEEDS, textFor, type Purpose } from '../src/ai-call.ts';
import { purposeTable } from '../src/features.ts';
import { MemoryStore } from './memory-store.ts';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'src');
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []; });

describe('the router is reached only through ai-call.ts', () => {
  it('no other API file calls router.generate( or router.stream(', () => {
    const offenders = walk(root).filter((f) => !f.endsWith('ai-call.ts') && /router\.(generate|stream)\(/.test(readFileSync(f, 'utf8')));
    assert.deepEqual(offenders, []);
  });
});

function setup(opts: { failing?: string[]; noVision?: boolean } = {}) {
  const store = new MemoryStore();
  const used: string[] = [];
  const notices: string[] = [];
  const adapter = (id: string, providerId: string): ProviderAdapter => {
    const res = (r: GenerateRequest): GenerateResponse => ({ text: `${id}:${r.modelId}`, toolCalls: [], stopReason: 'end_turn', modelId: r.modelId, usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } });
    return {
      providerId, supportedCapabilities: ['text'],
      async validateConnection() { return { ok: true, checkedAt: '' }; }, async listModels() { return []; },
      async generate(r) { used.push(`${id}:${r.modelId}`); if (opts.failing?.includes(id)) throw new ProviderError('down', 'quota_exhausted', { providerId }); return res(r); },
      async *stream(r): AsyncIterable<StreamEvent> { used.push(`${id}:${r.modelId}`); const x = res(r); yield { type: 'text_delta', text: x.text }; yield { type: 'done', response: x }; },
      classifyError() { return 'network_failure'; },
    };
  };
  const router = new Router({ adapterFor: async (c) => adapter(c.label, c.providerId), recorder: { record: () => {} }, sleep: async () => {} });
  const ai = createAiCaller({ router, store, purposes: purposeTable(), onNotice: ({ purpose, notice }) => { notices.push(`${purpose}:${notice.reason}`); } });
  return { store, used, notices, ai };
}

async function seed(store: MemoryStore) {
  await store.createOwner({ displayName: 'O' });
  const ws = await store.createWorkspace('', { name: 'Personal' });
  const a = await store.createConnection('', { providerId: 'anthropic', label: 'A', connectionType: 'api', locality: 'cloud_provider', billing: 'free', priority: 1 }, { kind: 'provider_api_key', value: 'k' });
  const b = await store.createConnection('', { providerId: 'google-gemini', label: 'B', connectionType: 'api', locality: 'cloud_provider', billing: 'free', priority: 2 }, { kind: 'provider_api_key', value: 'k' });
  await store.replaceModels('', a, [{ modelId: 'a-text', capabilities: ['text', 'streaming', 'structured_output'], contextWindow: 32_000 }]);
  await store.replaceModels('', b, [{ modelId: 'b-text', capabilities: ['text', 'streaming', 'structured_output'], contextWindow: 32_000 }, { modelId: 'b-small', capabilities: ['text'], contextWindow: 8_000 }]);
  await store.setActive('', { mode: 'free', pin: { connectionId: b, modelId: 'b-text' } });
  return { ws, a, b };
}

describe('generateFor', () => {
  it('every purpose follows the chosen model', async () => {
    const { store, used, ai } = setup();
    await seed(store);
    for (const purpose of Object.keys(purposeTable()) as Purpose[]) {
      used.length = 0;
      const r = await ai.generateFor(purpose, { userId: 'u' }, { messages: [{ role: 'user', content: 'x' }] });
      assert.equal(r.kind, 'ok', purpose);
      assert.deepEqual(used, ['B:b-text'], `${purpose} used the chosen model`);
    }
    assert.ok(PURPOSES.includes('summary') && PURPOSES.includes('chat'));
    assert.ok((PURPOSE_NEEDS.memory.capabilities as readonly string[]).includes('structured_output'));
  });

  it('a background purpose falls back inside the mode when the chosen model is down, and records a notice for the owner', async () => {
    const { store, used, notices, ai } = setup({ failing: ['B'] });
    await seed(store);
    const r = await ai.generateFor('research', { userId: 'u' }, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.kind, 'ok');
    assert.deepEqual(used, ['B:b-text', 'A:a-text']);
    assert.deepEqual(notices, ['research:pin_unavailable']);
    if (r.kind === 'ok') assert.equal(r.notice?.used?.modelId, 'a-text');
  });

  it('chat does not fall back: it pauses and says nothing to the background notices', async () => {
    const { store, used, notices, ai } = setup({ failing: ['B'] });
    await seed(store);
    const r = await ai.generateFor('chat', { userId: 'u' }, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.kind, 'pause');
    assert.deepEqual(used, ['B:b-text']);
    assert.deepEqual(notices, []);
  });

  it('a purpose that needs more than the chosen model can do carries on with another and says so', async () => {
    const { store, used, notices, ai } = setup();
    const { b } = await seed(store);
    await store.setActive('', { mode: 'free', pin: { connectionId: b, modelId: 'b-small' } });
    const r = await ai.generateFor('memory', { userId: 'u' }, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(r.kind, 'ok');
    assert.equal(used.at(-1), 'A:a-text', 'b-small cannot give structured output, so the connection default was used');
    assert.ok(notices.includes('memory:pin_missing_capability') || notices.includes('memory:pin_unavailable'));
  });

  it('textFor gives text, or nothing when there is no answer', async () => {
    const { store, ai } = setup({ failing: ['A', 'B'] });
    await seed(store);
    assert.equal(await textFor(ai.generateFor, 'summary', { userId: 'u' }, { messages: [{ role: 'user', content: 'x' }] }), undefined);
  });

  it('with no workspace there is nothing to route for', async () => {
    const { store, ai } = setup();
    await store.createOwner({ displayName: 'O' });
    assert.equal((await ai.generateFor('summary', { userId: 'u' }, { messages: [] })).kind, 'policy_conflict');
  });

  it('previewFor matches what a call does, including a one-off Auto', async () => {
    const { store, ai } = setup();
    const { b } = await seed(store);
    const pinned = await ai.previewFor('chat', { userId: 'u' }, {});
    assert.equal(pinned.selected?.connectionId, b);
    assert.equal(pinned.pinned, true);
    const once = await ai.previewFor('chat', { userId: 'u' }, { ignorePin: true });
    assert.equal(once.pinned, false);
    assert.equal(once.selected?.modelId, 'a-text', 'Auto uses the best connection, not the chosen one');
  });
});
