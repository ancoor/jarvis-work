/**
 * P1-07 Router execution: select → execute → classify → fallback / pause → record.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ProviderError,
  type GenerateRequest,
  type GenerateResponse,
  type ProviderAdapter,
  type ProviderErrorClass,
  type StreamEvent,
} from '@jarvis/contracts';
import { Router, type RoutingContext, type RoutingRecord } from '../src/router.ts';
import { ALL, catalog, claudeApi, defaultSettings, freeOther, gemini1, gemini3, ollama, req } from './fixtures.ts';

// ---------- Fake adapters ----------

type Behaviour = { kind: 'ok'; text: string } | { kind: 'fail'; error: ProviderErrorClass; retryAfter?: number } | { kind: 'failThenOk'; error: ProviderErrorClass; text: string };

function fakeAdapter(providerId: string, behaviour: Behaviour, log: string[]): ProviderAdapter {
  let attempts = 0;
  const ok = (text: string, modelId: string): GenerateResponse => ({
    text, toolCalls: [], stopReason: 'end_turn', modelId,
    usage: { inputTokens: 10, outputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0 },
  });
  const fail = (error: ProviderErrorClass, retryAfter?: number) => {
    const details: { providerId: string; retryAfterSeconds?: number } = { providerId };
    if (retryAfter !== undefined) details.retryAfterSeconds = retryAfter;
    return new ProviderError(`${providerId} ${error}`, error, details);
  };
  const run = (modelId: string): GenerateResponse => {
    attempts++;
    log.push(`${providerId}:${modelId}#${attempts}`);
    if (behaviour.kind === 'ok') return ok(behaviour.text, modelId);
    if (behaviour.kind === 'fail') throw fail(behaviour.error, behaviour.retryAfter);
    if (attempts === 1) throw fail(behaviour.error);
    return ok(behaviour.text, modelId);
  };
  return {
    providerId,
    supportedCapabilities: ['text', 'streaming', 'tool_calling', 'structured_output', 'vision', 'reasoning'],
    async validateConnection() { return { ok: true, checkedAt: '' }; },
    async listModels() { return []; },
    async generate(r: GenerateRequest) { return run(r.modelId); },
    async *stream(r: GenerateRequest): AsyncIterable<StreamEvent> {
      const res = run(r.modelId);
      for (const ch of res.text.split(' ')) yield { type: 'text_delta', text: ch + ' ' };
      yield { type: 'done', response: res };
    },
    classifyError(e) { return e instanceof ProviderError ? e.classification : 'network_failure'; },
  };
}

function ctx(over: Partial<RoutingContext> = {}): RoutingContext {
  return {
    layers: { global: { mode: 'free' } },
    settings: defaultSettings,
    connections: ALL,
    catalog,
    ...over,
  };
}

function makeRouter(adapters: Record<string, ProviderAdapter>, records: RoutingRecord[] = [], opts: { sleep?: (ms: number) => Promise<void>; budget?: Router['budget'] } = {}) {
  const r = new Router({
    adapterFor: (c) => {
      const a = adapters[c.id];
      if (!a) throw new Error(`no adapter for ${c.id}`);
      return a;
    },
    recorder: { record: (rec) => { records.push(rec); } },
    sleep: opts.sleep ?? (async () => {}),
    ...(opts.budget ? { budget: opts.budget } : {}),
  });
  return r;
}

const gen: GenerateRequest = { modelId: '', messages: [{ role: 'user', content: 'hi' }] };

describe('Router.generate: selection and recording', () => {
  it('selects the assigned Free Mode connection and records the outcome', async () => {
    const log: string[] = [];
    const records: RoutingRecord[] = [];
    const router = makeRouter({ 'gemini-1': fakeAdapter('google-gemini', { kind: 'ok', text: 'hello' }, log) }, records);
    const out = await router.generate(ctx(), req(), gen);
    assert.equal(out.kind, 'ok');
    if (out.kind !== 'ok') return;
    assert.equal(out.response.text, 'hello');
    assert.equal(out.connectionId, 'gemini-1');
    assert.deepEqual(log, ['google-gemini:text-model#1']);
    assert.equal(records.length, 1);
    const rec = records[0]!;
    assert.equal(rec.outcome, 'ok');
    assert.equal(rec.mode, 'free');
    assert.equal(rec.connectionId, 'gemini-1');
    assert.equal(rec.providerId, 'google-gemini');
    assert.equal(rec.modelId, 'text-model');
    assert.equal(rec.usage?.inputTokens, 10);
    assert.ok(typeof rec.latencyMs === 'number');
    assert.deepEqual(rec.attempts.map((a) => a.connectionId), ['gemini-1']);
  });

  it('returns a policy_conflict when a local-only policy is overridden without authorization', async () => {
    const router = makeRouter({});
    const out = await router.generate(ctx({ layers: { global: { mode: 'free' }, workspace: { mode: 'local', localOnly: true }, task: { mode: 'paid' } } }), req(), gen);
    assert.equal(out.kind, 'policy_conflict');
  });

  it('pauses with options when nothing is eligible, and records it', async () => {
    const records: RoutingRecord[] = [];
    const router = makeRouter({}, records);
    const out = await router.generate(ctx({ connections: [claudeApi, ollama] }), req(), gen);
    assert.equal(out.kind, 'pause');
    if (out.kind !== 'pause') return;
    assert.deepEqual(out.options, ['wait', 'switch_task_to_local', 'switch_task_to_paid']);
    assert.ok(out.excluded.some((e) => e.connectionId === 'claude-api' && e.reason === 'mode_mismatch'));
    assert.equal(records[0]!.outcome, 'pause');
  });
});

describe('Router.generate: failure handling', () => {
  it('on quota exhaustion falls back to a different provider, never a sibling Gemini account', async () => {
    const log: string[] = [];
    const records: RoutingRecord[] = [];
    const router = makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'fail', error: 'quota_exhausted' }, log),
      'gemini-3': fakeAdapter('google-gemini', { kind: 'ok', text: 'should not be used' }, log),
      'free-other': fakeAdapter('other-free', { kind: 'ok', text: 'from other' }, log),
    }, records);
    const out = await router.generate(ctx(), req(), gen);
    assert.equal(out.kind, 'ok');
    if (out.kind !== 'ok') return;
    assert.equal(out.connectionId, 'free-other');
    assert.deepEqual(log, ['google-gemini:text-model#1', 'other-free:text-model#1']);
    const rec = records[0]!;
    assert.deepEqual(rec.attempts.map((a) => [a.connectionId, a.outcome]), [['gemini-1', 'quota_exhausted'], ['free-other', 'ok']]);
    assert.ok(rec.skipped.some((s) => s.connectionId === 'gemini-3'));
  });

  it('retries the same connection once on a short rate limit, honouring retry-after via sleep', async () => {
    const log: string[] = [];
    const slept: number[] = [];
    const router = makeRouter(
      { 'gemini-1': fakeAdapter('google-gemini', { kind: 'failThenOk', error: 'rate_limited', text: 'second try' }, log) },
      [],
      { sleep: async (ms) => { slept.push(ms); } },
    );
    const out = await router.generate(ctx({ connections: [gemini1] }), req(), gen);
    assert.equal(out.kind, 'ok');
    assert.deepEqual(log, ['google-gemini:text-model#1', 'google-gemini:text-model#2']);
    assert.equal(slept.length, 1);
  });

  it('does not retry a long rate limit; goes straight to fallback', async () => {
    const log: string[] = [];
    const router = makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'fail', error: 'rate_limited', retryAfter: 120 }, log),
      'free-other': fakeAdapter('other-free', { kind: 'ok', text: 'ok' }, log),
    });
    const out = await router.generate(ctx({ connections: [gemini1, freeOther] }), req(), gen);
    assert.ok(out.kind === 'ok' && out.connectionId === 'free-other');
    assert.equal(log.filter((l) => l.startsWith('google-gemini')).length, 1);
  });

  it('fails immediately on non-recoverable errors without touching other connections', async () => {
    const log: string[] = [];
    const records: RoutingRecord[] = [];
    const router = makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'fail', error: 'policy_violation' }, log),
      'free-other': fakeAdapter('other-free', { kind: 'ok', text: 'ok' }, log),
    }, records);
    const out = await router.generate(ctx(), req(), gen);
    assert.equal(out.kind, 'error');
    if (out.kind !== 'error') return;
    assert.equal(out.error.classification, 'policy_violation');
    assert.deepEqual(log, ['google-gemini:text-model#1']);
    assert.equal(records[0]!.outcome, 'error');
  });

  it('pauses (never pays) when every free connection has failed', async () => {
    const log: string[] = [];
    const router = makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'fail', error: 'quota_exhausted' }, log),
      'free-other': fakeAdapter('other-free', { kind: 'fail', error: 'provider_internal_error' }, log),
      'claude-api': fakeAdapter('anthropic', { kind: 'ok', text: 'paid!' }, log),
    });
    const out = await router.generate(ctx({ connections: [gemini1, freeOther, claudeApi] }), req(), gen);
    assert.equal(out.kind, 'pause');
    assert.ok(!log.some((l) => l.startsWith('anthropic')));
  });

  it('never auto-retries a non-idempotent request', async () => {
    const log: string[] = [];
    const router = makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'fail', error: 'network_failure' }, log),
      'free-other': fakeAdapter('other-free', { kind: 'ok', text: 'ok' }, log),
    });
    const out = await router.generate(ctx(), req({ nonIdempotent: true }), gen);
    assert.equal(out.kind, 'error');
    assert.equal(log.length, 1);
  });
});

describe('Router.generate: structured output and budget', () => {
  it('validates structured output against the schema and reports a policy_violation on mismatch', async () => {
    const router = makeRouter({ 'gemini-1': fakeAdapter('google-gemini', { kind: 'ok', text: '{"ok":"yes"}' }, []) });
    const out = await router.generate(ctx(), req(), { ...gen, outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } });
    assert.equal(out.kind, 'error');
    if (out.kind !== 'error') return;
    assert.equal(out.error.classification, 'policy_violation');
    assert.match(out.error.message, /schema/i);
  });

  it('returns parsed structured output when valid', async () => {
    const router = makeRouter({ 'gemini-1': fakeAdapter('google-gemini', { kind: 'ok', text: '{"ok":true}' }, []) });
    const out = await router.generate(ctx(), req(), { ...gen, outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } });
    assert.equal(out.kind, 'ok');
    if (out.kind !== 'ok') return;
    assert.deepEqual(out.structured, { ok: true });
  });

  it('consults the budget gate before paid requests and pauses when it says so', async () => {
    const log: string[] = [];
    const router = makeRouter(
      { 'claude-api': fakeAdapter('anthropic', { kind: 'ok', text: 'paid' }, log) },
      [],
      { budget: { check: async () => ({ allow: false, reason: 'monthly_budget_exhausted' }) } },
    );
    const out = await router.generate(ctx({ layers: { global: { mode: 'paid' } } }), req(), gen);
    assert.equal(out.kind, 'pause');
    if (out.kind !== 'pause') return;
    assert.equal(out.reason, 'budget_exhausted');
    assert.equal(log.length, 0);
  });

  it('does not consult the budget gate for free or local connections', async () => {
    let checks = 0;
    const router = makeRouter(
      { 'gemini-1': fakeAdapter('google-gemini', { kind: 'ok', text: 'x' }, []) },
      [],
      { budget: { check: async () => { checks++; return { allow: true }; } } },
    );
    await router.generate(ctx(), req(), gen);
    assert.equal(checks, 0);
  });
});

describe('Router.stream', () => {
  it('streams from the selected connection and ends with a done event carrying the connection', async () => {
    const router = makeRouter({ 'gemini-1': fakeAdapter('google-gemini', { kind: 'ok', text: 'a b' }, []) });
    const events: StreamEvent[] = [];
    const result = await router.stream(ctx(), req(), gen, (e) => { events.push(e); });
    assert.equal(result.kind, 'ok');
    assert.deepEqual(events.filter((e) => e.type === 'text_delta').map((e) => (e as { text: string }).text), ['a ', 'b ']);
    assert.equal(events.at(-1)!.type, 'done');
  });

  it('falls back when the first connection fails before emitting anything', async () => {
    const log: string[] = [];
    const router = makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'fail', error: 'provider_internal_error' }, log),
      'free-other': fakeAdapter('other-free', { kind: 'ok', text: 'ok' }, log),
    });
    const result = await router.stream(ctx(), req(), gen, () => {});
    assert.ok(result.kind === 'ok' && result.connectionId === 'free-other');
  });
});

describe('Router.lockSession', () => {
  it('snapshots the effective mode and eligible connections so later changes do not affect the workflow', async () => {
    const router = makeRouter({ 'gemini-1': fakeAdapter('google-gemini', { kind: 'ok', text: 'x' }, []) });
    const locked = router.lockSession(ctx(), req());
    assert.equal(locked.kind, 'ok');
    if (locked.kind !== 'ok') return;
    assert.equal(locked.session.mode, 'free');
    assert.deepEqual(locked.session.eligibleConnectionIds, ['gemini-1', 'gemini-3', 'free-other']);
    assert.ok(Object.isFrozen(locked.session));

    // Mode changed globally afterwards; the locked session still routes as free.
    const out = await router.generate(ctx({ layers: { global: { mode: 'paid' } } }), req(), gen, locked.session);
    assert.ok(out.kind === 'ok' && out.connectionId === 'gemini-1');
  });
});

describe('Router: a model the user pinned for a conversation (spec 5.2 "control over model choice")', () => {
  /** Nothing is set aside for this workspace here (an assigned connection beats a pinned model: see the active-model tests). */
  const free = (over: Partial<RoutingContext> = {}) => ctx({ connections: ALL.map((c) => (c.id === 'gemini-1' ? { ...c, assignment: null } : c)), ...over });
  const lock = (router: Router, over: Partial<RoutingContext> = {}) => {
    const l = router.lockSession(free(over), req());
    assert.equal(l.kind, 'ok');
    if (l.kind !== 'ok') throw new Error('lock failed');
    return l.session;
  };

  it('routes to the pinned connection and model instead of the auto choice', async () => {
    const log: string[] = [];
    const router = makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'ok', text: 'auto' }, log),
      'free-other': fakeAdapter('other-free', { kind: 'ok', text: 'pinned' }, log),
    });
    const pinned = router.pinSession(free(), lock(router), { connectionId: 'free-other', modelId: 'text-model' });
    assert.equal(pinned.kind, 'ok');
    if (pinned.kind !== 'ok') return;
    const out = await router.generate(free(), req(), gen, pinned.session);
    assert.equal(out.kind, 'ok');
    if (out.kind === 'ok') assert.equal(out.connectionId, 'free-other');
    assert.deepEqual(log, ['other-free:text-model#1']);
  });

  it('cannot pin a connection outside the conversation mode: a Free chat never pins a paid model', () => {
    const router = makeRouter({});
    const r = router.pinSession(free(), lock(router), { connectionId: 'claude-api', modelId: 'text-model' });
    assert.equal(r.kind, 'not_eligible');
  });

  it('cannot pin a model the connection does not have', () => {
    const router = makeRouter({});
    const r = router.pinSession(free(), lock(router), { connectionId: 'free-other', modelId: 'no-such-model' });
    assert.equal(r.kind, 'not_eligible');
  });

  it('a failing pinned model is not silently replaced by another provider', async () => {
    const log: string[] = [];
    const router = makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'ok', text: 'auto' }, log),
      'free-other': fakeAdapter('other-free', { kind: 'fail', error: 'quota_exhausted' }, log),
    });
    const pinned = router.pinSession(free(), lock(router), { connectionId: 'free-other', modelId: 'text-model' });
    if (pinned.kind !== 'ok') throw new Error('pin failed');
    const out = await router.generate(free(), req(), gen, pinned.session);
    assert.notEqual(out.kind, 'ok');
    assert.ok(!log.some((l) => l.startsWith('google-gemini')), 'no fallback away from the pinned model');
  });

  it('clearing the pin returns to auto selection', async () => {
    const log: string[] = [];
    const router = makeRouter({ 'gemini-1': fakeAdapter('google-gemini', { kind: 'ok', text: 'auto' }, log) });
    const pinned = router.pinSession(free(), lock(router), { connectionId: 'free-other', modelId: 'text-model' });
    if (pinned.kind !== 'ok') throw new Error('pin failed');
    const auto = router.pinSession(free(), pinned.session, null);
    if (auto.kind !== 'ok') throw new Error('unpin failed');
    assert.equal(auto.session.pin, undefined);
    const out = await router.generate(free(), req(), gen, auto.session);
    if (out.kind === 'ok') assert.equal(out.connectionId, 'gemini-1');
  });
});

describe('Router: a pause says why', () => {
  it('a pause after a failed attempt carries the provider error that caused it', async () => {
    const records: RoutingRecord[] = [];
    const router = makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'fail', error: 'quota_exhausted' }, []),
      'gemini-3': fakeAdapter('google-gemini', { kind: 'fail', error: 'quota_exhausted' }, []),
      'free-other': fakeAdapter('other-free', { kind: 'fail', error: 'quota_exhausted' }, []),
    }, records);
    const out = await router.generate(ctx(), req(), gen);
    assert.equal(out.kind, 'pause');
    if (out.kind !== 'pause') return;
    const last = records.at(-1)!.attempts.at(-1)!;
    assert.deepEqual(
      { c: out.cause?.classification, p: out.cause?.providerId, m: out.cause?.modelId },
      { c: last.outcome, p: last.providerId, m: last.modelId },
      'the cause is the last failed attempt',
    );
    assert.match(out.cause?.message ?? '', /quota_exhausted/);
  });

  it('a pause with nothing eligible at all has no cause', async () => {
    const router = makeRouter({});
    const out = await router.generate(ctx({ connections: [] }), req(), gen);
    assert.equal(out.kind, 'pause');
    if (out.kind === 'pause') assert.equal(out.cause, undefined);
  });
});

describe('Router: Smart mode (ADR-0009)', () => {
  const smartCtx = (over: Partial<RoutingContext> = {}) => ctx({ layers: { global: { mode: 'smart' } }, ...over });
  const ask = (text: string): GenerateRequest => ({ modelId: '', messages: [{ role: 'user', content: text }] });
  const ok = (provider: string, log: string[]) => fakeAdapter(provider, { kind: 'ok', text: provider }, log);
  const adapters = (log: string[]) => ({
    'gemini-1': ok('google-gemini', log), 'free-other': ok('other-free', log),
    'claude-api': ok('anthropic', log), 'openai-api': ok('openai', log), 'ollama': ok('ollama', log),
  });

  it('simple talk goes to a free model, and is recorded as free with the reason', async () => {
    const log: string[] = [];
    const records: RoutingRecord[] = [];
    const out = await makeRouter(adapters(log), records).generate(smartCtx(), req(), ask('What are you doing?'));
    assert.equal(out.kind, 'ok');
    if (out.kind === 'ok') assert.equal(out.mode, 'free');
    assert.match(log[0]!, /^google-gemini/);
    assert.equal(records.at(-1)!.mode, 'free');
    assert.match(records.at(-1)!.selectionReason, /smart: simple/);
  });

  it('complex work goes to a paid model', async () => {
    const log: string[] = [];
    const records: RoutingRecord[] = [];
    const out = await makeRouter(adapters(log), records).generate(smartCtx(), req(), ask('Design a database schema for a library with loans and holds'));
    if (out.kind !== 'ok') throw new Error(out.kind);
    assert.equal(out.mode, 'paid');
    assert.match(records.at(-1)!.selectionReason, /smart: complex \(design/);
  });

  it('offline goes straight to the local model', async () => {
    const log: string[] = [];
    const out = await makeRouter(adapters(log)).generate(smartCtx({ online: false }), req(), ask('Design a schema'));
    if (out.kind !== 'ok') throw new Error(out.kind);
    assert.equal(out.mode, 'local');
    assert.deepEqual(log.map((l) => l.split(':')[0]), ['ollama']);
  });

  it('when the free tier is exhausted, simple talk falls back to local, never to paid', async () => {
    const log: string[] = [];
    const out = await makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'fail', error: 'quota_exhausted' }, log),
      'free-other': fakeAdapter('other-free', { kind: 'fail', error: 'quota_exhausted' }, log),
      'claude-api': ok('anthropic', log), 'openai-api': ok('openai', log), 'ollama': ok('ollama', log),
    }).generate(smartCtx(), req(), ask('hi'));
    if (out.kind !== 'ok') throw new Error(out.kind);
    assert.equal(out.mode, 'local');
    assert.ok(!log.some((l) => /^(anthropic|openai)/.test(l)), 'simple talk never paid');
  });

  it('with only a local model configured, everything stays local', async () => {
    const log: string[] = [];
    const out = await makeRouter({ ollama: ok('ollama', log) }).generate(smartCtx({ connections: [ollama] }), req(), ask('Design a schema'));
    if (out.kind !== 'ok') throw new Error(out.kind);
    assert.equal(out.mode, 'local');
  });

  it('a local-only workspace narrows Smart to local instead of conflicting', async () => {
    const log: string[] = [];
    const out = await makeRouter(adapters(log)).generate(smartCtx({ layers: { global: { mode: 'smart' }, workspace: { localOnly: true } } }), req(), ask('hi'));
    if (out.kind !== 'ok') throw new Error(out.kind);
    assert.equal(out.mode, 'local');
  });

  it('a Smart chat locks every tier it may use, and a pin can be any of them', () => {
    const router = makeRouter({});
    const lock = router.lockSession(smartCtx(), req());
    if (lock.kind !== 'ok') throw new Error('lock');
    assert.equal(lock.session.mode, 'smart');
    for (const id of ['gemini-1', 'claude-api', 'ollama']) assert.ok(lock.session.eligibleConnectionIds.includes(id), id);
    assert.equal(router.pinSession(smartCtx(), lock.session, { connectionId: 'ollama', modelId: 'text-model' }).kind, 'ok');
  });
});

describe('Router: no same-provider account rotation, even after a hop (ADR-0002)', () => {
  it('after Gemini account 1 and another provider both fail, Gemini account 3 is still never tried', async () => {
    const log: string[] = [];
    const out = await makeRouter({
      'gemini-1': fakeAdapter('google-gemini', { kind: 'fail', error: 'quota_exhausted' }, log),
      'free-other': fakeAdapter('other-free', { kind: 'fail', error: 'quota_exhausted' }, log),
      'gemini-3': fakeAdapter('google-gemini', { kind: 'ok', text: 'sibling' }, log),
    }).generate(ctx(), req(), gen);
    assert.equal(out.kind, 'pause');
    assert.deepEqual(log.map((l) => l.split(':')[0]), ['google-gemini', 'other-free'], 'gemini-3 must not be tried');
  });
});

describe('Router: a connection\'s default model is what Auto uses', () => {
  const twoModels = (preferredModelId?: string) => ({
    ...ollama,
    models: [
      { modelId: 'qwen3:4b', capabilities: ['text', 'streaming', 'reasoning'] as const, contextWindow: 32000 },
      { modelId: 'qwen3:4b-instruct', capabilities: ['text', 'streaming'] as const, contextWindow: 32000 },
    ],
    ...(preferredModelId ? { preferredModelId } : {}),
  });
  const localCtx = (c: ReturnType<typeof twoModels>) => ctx({ layers: { global: { mode: 'local' } }, connections: [c] });

  it('without a default, Auto takes the first capable model (unchanged)', async () => {
    const log: string[] = [];
    await makeRouter({ ollama: fakeAdapter('ollama', { kind: 'ok', text: 'x' }, log) }).generate(localCtx(twoModels()), req(), gen);
    assert.deepEqual(log, ['ollama:qwen3:4b#1']);
  });

  it('with a default, Auto uses it', async () => {
    const log: string[] = [];
    await makeRouter({ ollama: fakeAdapter('ollama', { kind: 'ok', text: 'x' }, log) }).generate(localCtx(twoModels('qwen3:4b-instruct')), req(), gen);
    assert.deepEqual(log, ['ollama:qwen3:4b-instruct#1']);
  });

  it('a default that lacks a needed capability is passed over for one that has it', async () => {
    const log: string[] = [];
    await makeRouter({ ollama: fakeAdapter('ollama', { kind: 'ok', text: 'x' }, log) })
      .generate(localCtx(twoModels('qwen3:4b-instruct')), req({ requiredCapabilities: ['text', 'reasoning'] }), gen);
    assert.deepEqual(log, ['ollama:qwen3:4b#1']);
  });
});

describe('Router: a connection whose adapter cannot be built is skipped like any failure', () => {
  it('falls back to the next provider instead of ending the request', async () => {
    const log: string[] = [];
    // gemini-1 has no adapter (e.g. its stored credential cannot be decrypted).
    const out = await makeRouter({ 'free-other': fakeAdapter('other-free', { kind: 'ok', text: 'fallback' }, log) }).generate(ctx(), req(), gen);
    assert.equal(out.kind, 'ok');
    if (out.kind === 'ok') assert.equal(out.connectionId, 'free-other');
  });

  it('Smart: an unusable free connection drops simple talk to the local model', async () => {
    const log: string[] = [];
    const out = await makeRouter({ ollama: fakeAdapter('ollama', { kind: 'ok', text: 'local' }, log) })
      .generate(ctx({ layers: { global: { mode: 'smart' } }, connections: [gemini1, ollama] }), req(), { modelId: '', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(out.kind, 'ok');
    if (out.kind === 'ok') assert.equal(out.mode, 'local');
  });

  it('with nothing else to try it pauses, naming the cause', async () => {
    const out = await makeRouter({}).generate(ctx({ connections: [gemini1] }), req(), gen);
    assert.equal(out.kind, 'pause');
    if (out.kind === 'pause') assert.match(out.cause?.message ?? '', /adapter unavailable/);
  });
});
