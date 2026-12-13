import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderError, type GenerateRequest, type GenerateResponse, type ModelInfo, type ProviderAdapter } from '@jarvis/contracts';
import { probeModel, refreshRegistry, routableCapabilities, type RegistryModel } from '../src/model-registry.ts';

function adapter(models: ModelInfo[], behaviour: (r: GenerateRequest) => GenerateResponse | Error, calls: GenerateRequest[] = []): ProviderAdapter {
  return {
    providerId: 'p',
    supportedCapabilities: ['text'],
    async validateConnection() { return { ok: true, checkedAt: '' }; },
    async listModels() { return models; },
    async generate(r) { calls.push(r); const out = behaviour(r); if (out instanceof Error) throw out; return out; },
    async *stream() { throw new Error('unused'); },
    classifyError() { return 'network_failure'; },
  };
}
const ok = (text: string, toolCalls: GenerateResponse['toolCalls'] = []): GenerateResponse => ({ text, toolCalls, stopReason: 'end_turn', modelId: 'm', usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } });
const full: ModelInfo = { modelId: 'm1', capabilities: ['text', 'streaming', 'tool_calling', 'structured_output', 'vision'], contextWindow: 1000 };
const NOW = () => Date.parse('2026-11-16T00:00:00Z');

describe('probeModel', () => {
  it('verifies text, structured output and tool calling with small requests, and trusts vision from discovery', async () => {
    const calls: GenerateRequest[] = [];
    const a = adapter([full], (r) => {
      if (r.outputSchema) return ok('{"ok":true}');
      if (r.tools) return ok('', [{ id: 't', name: 'ping', input: {} }]);
      return ok('pong');
    }, calls);
    const p = await probeModel(a, full);
    assert.deepEqual([...p.verified].sort(), ['streaming', 'structured_output', 'text', 'tool_calling', 'vision'].sort());
    assert.ok(calls.every((c) => (c.maxOutputTokens ?? 0) <= 64 && c.cacheStablePrefix === false), 'probes are tiny and uncached');
  });

  it('drops claimed capabilities that fail the probe', async () => {
    const a = adapter([full], (r) => (r.outputSchema ? ok('not json') : r.tools ? ok('I will not call tools') : ok('pong')));
    const p = await probeModel(a, full);
    assert.ok(!p.verified.includes('structured_output'));
    assert.ok(!p.verified.includes('tool_calling'));
    assert.ok(p.verified.includes('text'));
  });

  it('reports an error when even the text probe fails', async () => {
    const a = adapter([full], () => new ProviderError('down', 'provider_internal_error', { providerId: 'p' }));
    const p = await probeModel(a, full);
    assert.deepEqual(p.verified, []);
    assert.match(p.error ?? '', /down/);
  });
});

describe('refreshRegistry', () => {
  it('probes new models (up to maxProbes), marks them active, keeps discovery timestamps', async () => {
    const models = [full, { ...full, modelId: 'm2' }, { ...full, modelId: 'm3' }];
    const a = adapter(models, () => ok('pong'));
    const r = await refreshRegistry(a, [], { maxProbes: 2, now: NOW });
    assert.deepEqual(r.probed, ['m1', 'm2']);
    assert.equal(r.models.find((m) => m.modelId === 'm1')!.status, 'active');
    assert.equal(r.models.find((m) => m.modelId === 'm3')!.status, 'unverified');
    assert.equal(r.models[0]!.discoveredAt, '2026-11-16T00:00:00.000Z');
  });

  it('does not re-probe already active models by default, and marks vanished models missing', async () => {
    const prev: RegistryModel[] = [
      { ...full, status: 'active', verified: ['text'], discoveredAt: 'old', validatedAt: 'old' },
      { ...full, modelId: 'gone', status: 'active', verified: ['text'], discoveredAt: 'old' },
    ];
    const a = adapter([full], () => ok('pong'));
    const r = await refreshRegistry(a, prev, { now: NOW });
    assert.deepEqual(r.probed, []);
    assert.equal(r.models.find((m) => m.modelId === 'm1')!.discoveredAt, 'old');
    assert.equal(r.models.find((m) => m.modelId === 'gone')!.status, 'missing');
  });

  it('re-probes everything with probe: all and degrades an active model whose probe now fails', async () => {
    const prev: RegistryModel[] = [{ ...full, status: 'active', verified: ['text'], discoveredAt: 'old' }];
    const a = adapter([full], () => new Error('boom'));
    const r = await refreshRegistry(a, prev, { probe: 'all', now: NOW });
    assert.equal(r.models[0]!.status, 'degraded');
    assert.equal(r.errors.length, 1);
  });

  it('keeps the previous registry when discovery itself fails', async () => {
    const prev: RegistryModel[] = [{ ...full, status: 'active', verified: ['text'], discoveredAt: 'old' }];
    const a: ProviderAdapter = { ...adapter([], () => ok('')), async listModels() { throw new ProviderError('401', 'authentication_failure', { providerId: 'p' }); } };
    const r = await refreshRegistry(a, prev);
    assert.equal(r.models.length, 1);
    assert.equal(r.models[0]!.status, 'active');
    assert.equal(r.errors[0]!.modelId, '*');
  });

  it('probes preferred models first', async () => {
    const a = adapter([full, { ...full, modelId: 'fav' }], () => ok('pong'));
    const r = await refreshRegistry(a, [], { maxProbes: 1, prefer: ['fav'] });
    assert.deepEqual(r.probed, ['fav']);
  });
});

describe('routableCapabilities', () => {
  it('uses verified capabilities for active models, claims for unverified, none for missing', () => {
    const base = { ...full, discoveredAt: 'x' };
    assert.deepEqual(routableCapabilities({ ...base, status: 'active', verified: ['text', 'vision'] }), ['text', 'vision']);
    assert.deepEqual(routableCapabilities({ ...base, status: 'unverified', verified: [] }), full.capabilities);
    assert.deepEqual(routableCapabilities({ ...base, status: 'missing', verified: ['text'] }), []);
  });
});
