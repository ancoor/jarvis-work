/**
 * The owner's one active model (docs/architecture/active-model.md): what a pinned model changes, what outranks it, and the
 * invariant that a pin can never lead the router outside the candidates the rules already allow.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Capability, ProviderConnection } from '@jarvis/contracts';
import { ProviderError, type GenerateRequest, type GenerateResponse, type ProviderAdapter } from '@jarvis/contracts';
import { applyActive, explainHere, isStrictPurpose, type ActiveChoice } from '../src/policy/active.ts';
import { findEligibleConnections } from '../src/policy/eligibility.ts';
import { Router, type RoutingContext } from '../src/router.ts';
import { ALL, catalog, claudeApi, conn, defaultSettings, freeOther, gemini1, gemini3, ollama, req } from './fixtures.ts';

const open = (c: ProviderConnection): ProviderConnection => ({ ...c, assignment: null });

function run(over: { active?: ActiveChoice; mode?: 'free' | 'paid' | 'local'; connections?: ProviderConnection[]; localOnly?: boolean; strict?: boolean; request?: ReturnType<typeof req> }) {
  const mode = over.mode ?? 'free';
  const connections = over.connections ?? ALL.map(open);
  const request = over.request ?? req();
  const found = findEligibleConnections({ mode, settings: defaultSettings, request, connections });
  return applyActive({ active: over.active, modeOverridden: false, localOnly: over.localOnly ?? false, candidates: found.candidates.map((c) => ({ ...c, mode })), excluded: found.excluded, connections, request, strict: over.strict ?? false });
}

const pin = (connectionId: string, modelId = 'text-model') => ({ mode: 'free' as const, pin: { connectionId, modelId } });

describe('applyActive', () => {
  it('leaves the candidates alone with no pin (Auto inside the mode)', () => {
    const r = run({});
    assert.equal(r.pinned, false);
    assert.equal(r.notice, undefined);
    assert.ok(r.candidates.length > 1);
  });

  it('a pin that fits leads; the others follow as fallback when the purpose is not strict', () => {
    const r = run({ active: pin('free-other') });
    assert.equal(r.pinned, true);
    assert.equal(r.candidates[0]!.connection.id, 'free-other');
    assert.ok(r.candidates.length > 1);
  });

  it('strict (chat): only the pin is tried', () => {
    const r = run({ active: pin('free-other'), strict: true });
    assert.deepEqual(r.candidates.map((c) => c.connection.id), ['free-other']);
  });

  it('a pin whose model lacks a needed ability: background carries on with a notice, chat pauses', () => {
    const two = conn({ id: 'two', providerId: 'other-free', models: [{ modelId: 'big', capabilities: ['text', 'streaming', 'vision'], contextWindow: 100_000 }, { modelId: 'small', capabilities: ['text', 'streaming'], contextWindow: 8_000 }] });
    const request = { ...req(), requiredCapabilities: ['text', 'vision'] as Capability[] };
    const bg = run({ active: pin('two', 'small'), connections: [two, open(gemini3)], request });
    assert.equal(bg.pinned, false);
    assert.equal(bg.blocked, false);
    assert.equal(bg.notice?.reason, 'pin_missing_capability');
    assert.ok(bg.candidates.length > 0, 'the normal order is kept');
    const chat = run({ active: pin('two', 'small'), connections: [two, open(gemini3)], request, strict: true });
    assert.equal(chat.blocked, true);
  });

  it('checks the pinned model itself, not the first model the connection has', () => {
    const two = conn({ id: 'two', providerId: 'other-free', models: [{ modelId: 'big', capabilities: ['text', 'streaming', 'vision'], contextWindow: 100_000 }, { modelId: 'small', capabilities: ['text', 'streaming'], contextWindow: 8_000 }] });
    const request = { ...req(), requiredCapabilities: ['text', 'streaming', 'vision'] as Capability[] };
    const chat = run({ active: pin('two', 'small'), connections: [two], request, strict: true });
    assert.equal(chat.blocked, true);
    assert.equal(chat.notice?.reason, 'pin_missing_capability');
    assert.deepEqual(chat.candidates, []);
    const ok = run({ active: pin('two', 'big'), connections: [two], request, strict: true });
    assert.equal(ok.candidates[0]!.modelId, 'big');
  });

  it('a pin that needs more memory than its model has is too small', () => {
    const small = conn({ id: 'small', providerId: 'other-free', models: [{ modelId: 'a', capabilities: ['text', 'streaming'], contextWindow: 4_000 }, { modelId: 'b', capabilities: ['text', 'streaming'], contextWindow: 64_000 }] });
    const r = run({ active: pin('small', 'a'), connections: [small], request: { ...req(), minContextWindow: 10_000 }, strict: true });
    assert.equal(r.blocked, true);
    assert.equal(r.notice?.reason, 'pin_too_small');
  });

  it('an unhealthy pin pauses in chat and falls back in the background', () => {
    const down = { ...open(freeOther), healthy: false };
    const connections = [down, open(gemini3)];
    const chat = run({ active: pin('free-other'), connections, strict: true });
    assert.equal(chat.blocked, true);
    assert.equal(chat.notice?.reason, 'pin_unavailable');
    const bg = run({ active: pin('free-other'), connections });
    assert.equal(bg.blocked, false);
    assert.equal(bg.candidates[0]!.connection.id, 'gemini-3');
    assert.equal(bg.notice?.reason, 'pin_unavailable');
  });

  it('a deleted connection is Auto in the mode with a notice, even for chat', () => {
    const r = run({ active: pin('gone'), strict: true });
    assert.equal(r.blocked, false);
    assert.ok(r.candidates.length > 0);
    assert.equal(r.notice?.reason, 'pin_unavailable');
  });

  it('a connection assigned to this workspace or purpose keeps beating the pin, and the notice says so', () => {
    const assigned = { ...gemini1, assignment: { workspaceIds: ['ws-personal'] } };
    const r = run({ active: pin('free-other'), connections: [assigned, open(freeOther)], strict: true });
    assert.equal(r.pinned, false);
    assert.equal(r.candidates[0]!.connection.id, 'gemini-1');
    assert.equal(r.notice?.reason, 'assigned');
    const same = run({ active: pin('gemini-1'), connections: [assigned, open(freeOther)] });
    assert.equal(same.pinned, true, 'a pin that IS the assigned connection is used');
  });

  it('local-only wins: a cloud pin is dropped for the local model with the local_only reason', () => {
    const connections = [open(gemini3), open(ollama)];
    const found = findEligibleConnections({ mode: 'local', settings: defaultSettings, request: req(), connections });
    const r = applyActive({ active: pin('gemini-3'), modeOverridden: true, localOnly: true, candidates: found.candidates.map((c) => ({ ...c, mode: 'local' as const })), excluded: found.excluded, connections, request: req(), strict: true });
    assert.equal(r.blocked, false);
    assert.equal(r.notice?.reason, 'local_only');
    assert.deepEqual(r.candidates.map((c) => c.connection.id), ['ollama']);
  });

  it('a workspace mode rule and a workspace allow-list are reported as their own reasons', () => {
    const found = findEligibleConnections({ mode: 'free', settings: defaultSettings, request: req(), connections: ALL.map(open) });
    const base = { candidates: found.candidates, excluded: found.excluded, connections: ALL.map(open), request: req(), localOnly: false, strict: false };
    assert.equal(applyActive({ ...base, active: pin('claude-api'), modeOverridden: true }).notice?.reason, 'workspace_mode');
    const policy = findEligibleConnections({ mode: 'free', settings: defaultSettings, request: req(), connections: ALL.map(open), workspacePolicy: { workspaceId: 'ws-personal', allowedProviderIds: ['google-gemini'] } });
    assert.equal(applyActive({ ...base, candidates: policy.candidates, excluded: policy.excluded, active: pin('free-other'), modeOverridden: false }).notice?.reason, 'provider_not_allowed');
  });
});

describe('explainHere', () => {
  it('says local_only whenever a local-only rule applies and the owner did not choose Local', () => {
    assert.equal(explainHere({ globalMode: 'paid', effectiveMode: 'local', localOnly: true }), 'local_only');
    assert.equal(explainHere({ globalMode: 'smart', effectiveMode: 'local', localOnly: true }), 'local_only');
    assert.equal(explainHere({ globalMode: 'local', effectiveMode: 'local', localOnly: true }), null);
  });
  it('says workspace_mode when the workspace picked another mode, and nothing when nothing overrides', () => {
    assert.equal(explainHere({ globalMode: 'paid', effectiveMode: 'free', localOnly: false }), 'workspace_mode');
    assert.equal(explainHere({ globalMode: 'paid', effectiveMode: 'paid', localOnly: false }), null);
  });
});

describe('isStrictPurpose', () => {
  it('chat and any purpose a feature marks strict are strict; background work is not', () => {
    assert.ok(isStrictPurpose('chat') && isStrictPurpose('extra_chat', ['extra_chat']));
    assert.ok(!isStrictPurpose('extra_chat'));
    assert.ok(!isStrictPurpose('research') && !isStrictPurpose(undefined));
  });
});

describe('property: a pin never leaves the eligible set', () => {
  // A small deterministic generator, so a failure is reproducible.
  let seed = 20260101;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

  it('over random connection sets, modes, privacy and pins, the answer is always among the eligible candidates', () => {
    const caps: Capability[][] = [['text', 'streaming'], ['text', 'streaming', 'vision'], ['text']];
    for (let i = 0; i < 400; i++) {
      const n = 1 + Math.floor(rnd() * 5);
      const connections: ProviderConnection[] = Array.from({ length: n }, (_, k) => {
        const kind = pick(['free', 'paid', 'local'] as const);
        return conn({
          id: `c${k}`, providerId: `p${k}`, priority: Math.floor(rnd() * 5),
          billing: kind === 'local' ? 'self_hosted' : kind, connectionType: kind === 'local' ? 'local_endpoint' : 'api', locality: kind === 'local' ? 'local_machine' : 'cloud_provider',
          enabled: rnd() > 0.15, healthy: rnd() > 0.15, quotaExhausted: rnd() > 0.9,
          assignment: rnd() > 0.8 ? { workspaceIds: ['ws-personal'] } : rnd() > 0.9 ? { workspaceIds: ['other'] } : null,
          models: [{ modelId: 'm1', capabilities: pick(caps), contextWindow: pick([2000, 8000, 128_000]) }, { modelId: 'm2', capabilities: pick(caps), contextWindow: pick([4000, 32_000]) }],
        });
      });
      const mode = pick(['free', 'paid', 'local'] as const);
      const request = { ...req(), requiredCapabilities: pick(caps), minContextWindow: pick([0, 3000, 20_000]) };
      const found = findEligibleConnections({ mode, settings: defaultSettings, request, connections });
      const eligibleIds = new Set(found.candidates.map((c) => c.connection.id));
      const pinConn = pick([...connections.map((c) => c.id), 'gone']);
      const strict = rnd() > 0.5;
      const r = applyActive({ active: { mode, pin: { connectionId: pinConn, modelId: pick(['m1', 'm2', 'nope']) } }, modeOverridden: rnd() > 0.5, localOnly: mode === 'local' && rnd() > 0.5, candidates: found.candidates.map((c) => ({ ...c, mode })), excluded: found.excluded, connections, request, strict });
      for (const c of r.candidates) {
        assert.ok(eligibleIds.has(c.connection.id), `case ${i}: ${c.connection.id} is not eligible in ${mode}`);
        const m = c.connection.models.find((x) => x.modelId === c.modelId);
        assert.ok(m, `case ${i}: ${c.modelId} is not a model of ${c.connection.id}`);
        if (r.pinned && c.connection.id === pinConn) {
          assert.ok(request.requiredCapabilities.every((cap) => m.capabilities.includes(cap)), `case ${i}: the pinned model has the needed abilities`);
          assert.ok(m.contextWindow >= (request.minContextWindow ?? 0), `case ${i}: the pinned model is big enough`);
        }
      }
      if (strict && r.pinned) assert.equal(r.candidates.length, 1);
      if (r.blocked) assert.equal(r.candidates.length, 0);
    }
  });
});

// ---------- Through the router ----------

function adapter(providerId: string, log: string[], fail?: 'quota_exhausted'): ProviderAdapter {
  const res = (m: string): GenerateResponse => ({ text: `${providerId}:${m}`, toolCalls: [], stopReason: 'end_turn', modelId: m, usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } });
  return {
    providerId, supportedCapabilities: ['text', 'streaming', 'vision'],
    async validateConnection() { return { ok: true, checkedAt: '' }; },
    async listModels() { return []; },
    async generate(r: GenerateRequest) { log.push(`${providerId}:${r.modelId}`); if (fail) throw new ProviderError('x', fail, { providerId }); return res(r.modelId); },
    async *stream(r: GenerateRequest) { log.push(`${providerId}:${r.modelId}`); if (fail) throw new ProviderError('x', fail, { providerId }); const x = res(r.modelId); yield { type: 'text_delta' as const, text: x.text }; yield { type: 'done' as const, response: x }; },
    classifyError() { return 'network_failure'; },
  };
}
const router = (log: string[], failing: string[] = [], budget?: ConstructorParameters<typeof Router>[0]['budget']) => new Router({ adapterFor: (c) => adapter(c.providerId, log, failing.includes(c.id) ? 'quota_exhausted' : undefined), recorder: { record: () => {} }, sleep: async () => {}, ...(budget ? { budget } : {}) });
const ctx = (over: Partial<RoutingContext> = {}): RoutingContext => ({ layers: { global: { mode: 'free' } }, settings: defaultSettings, connections: ALL.map(open), catalog, ...over });
const gen = { modelId: '', messages: [{ role: 'user' as const, content: 'hi' }] };

describe('Router with the active model', () => {
  it('a background purpose follows the pin; a failing pin falls back inside the mode and says so', async () => {
    const log: string[] = [];
    const r1 = await router(log).generate(ctx({ active: { mode: 'free', pin: { connectionId: 'free-other', modelId: 'text-model' } } }), req({ purpose: 'research' }), gen);
    assert.equal(r1.kind === 'ok' && r1.connectionId, 'free-other');
    const log2: string[] = [];
    const r2 = await router(log2, ['free-other']).generate(ctx({ active: { mode: 'free', pin: { connectionId: 'free-other', modelId: 'text-model' } } }), req({ purpose: 'research' }), gen);
    assert.equal(r2.kind, 'ok');
    if (r2.kind === 'ok') {
      assert.notEqual(r2.connectionId, 'free-other');
      assert.equal(r2.notice?.reason, 'pin_unavailable');
      assert.equal(r2.notice?.used?.connectionId, r2.connectionId);
      assert.equal(ALL.find((c) => c.id === r2.connectionId)?.billing, 'free', 'never crosses modes');
    }
  });

  it('chat with a failing pin pauses with choices instead of switching', async () => {
    const log: string[] = [];
    const r = await router(log, ['free-other']).generate(ctx({ active: { mode: 'free', pin: { connectionId: 'free-other', modelId: 'text-model' } } }), req({ purpose: 'chat' }), gen);
    assert.equal(r.kind, 'pause');
    assert.deepEqual(log, ['other-free:text-model']);
  });

  it('a pinned paid model is paused by the budget in chat with an explicit way out', async () => {
    const log: string[] = [];
    const r = await router(log, [], { check: async () => ({ allow: false, reason: 'monthly_budget_exhausted' }) }).generate(ctx({ layers: { global: { mode: 'paid' } }, active: { mode: 'paid', pin: { connectionId: 'claude-api', modelId: 'text-model' } } }), req({ purpose: 'chat' }), gen);
    assert.equal(r.kind === 'pause' && r.reason, 'budget_exhausted');
    if (r.kind === 'pause') {
      assert.ok(r.options.includes('switch_task_to_free'));
      assert.equal(r.notice?.reason, 'budget_paused');
    }
    assert.deepEqual(log, []);
  });

  it('preview says what would answer without calling anyone, with the real memory size of the chosen model', async () => {
    const log: string[] = [];
    const p = await router(log).preview(ctx({ layers: { global: { mode: 'paid' } }, active: { mode: 'paid', pin: { connectionId: 'claude-api', modelId: 'text-model' } } }), req({ purpose: 'chat' }));
    assert.equal(p.selected?.connectionId, 'claude-api');
    assert.equal(p.selected?.contextWindow, 200_000);
    assert.equal(p.pinned, true);
    assert.equal(p.here, null);
    assert.deepEqual(log, []);
  });

  it('preview in a local-only workspace reports local_only and the local model, whatever the pin', async () => {
    const p = await router([]).preview(ctx({ layers: { global: { mode: 'paid' }, workspace: { mode: 'local', localOnly: true } }, active: { mode: 'paid', pin: { connectionId: 'claude-api', modelId: 'text-model' } } }), req({ purpose: 'chat' }));
    assert.equal(p.here, 'local_only');
    assert.equal(p.selected?.connectionId, 'ollama');
    assert.equal(p.notice?.reason, 'local_only');
  });

  it('a local-only workspace never sends anything to a cloud adapter, even for a background purpose with a cloud pin', async () => {
    const log: string[] = [];
    const r = await router(log).generate(ctx({ layers: { global: { mode: 'paid' }, workspace: { mode: 'local', localOnly: true } }, active: { mode: 'paid', pin: { connectionId: 'claude-api', modelId: 'text-model' } } }), req({ purpose: 'research' }), gen);
    assert.equal(r.kind, 'ok');
    assert.deepEqual(log, ['ollama:text-model']);
  });

  it('preview with nothing to answer says so', async () => {
    const p = await router([]).preview(ctx({ connections: [] }), req());
    assert.equal(p.selected, undefined);
    assert.equal(p.blocked, 'none');
  });

  it('preview reports a paused budget for a paid choice', async () => {
    const p = await router([], [], { check: async () => ({ allow: false }) }).preview(ctx({ layers: { global: { mode: 'paid' } }, active: { mode: 'paid', pin: { connectionId: 'claude-api', modelId: 'text-model' } } }), req());
    assert.equal(p.blocked, 'budget_paused');
  });

  it('keeps claudeApi in scope of the fixtures', () => assert.ok(claudeApi.models[0]!.contextWindow >= 200_000));
});
