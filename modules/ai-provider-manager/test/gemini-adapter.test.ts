/**
 * P1-04 Gemini adapter. Contract tests against a fake fetch; no network, no keys.
 * Wire shapes follow the Gemini Interactions API docs (v1beta, stateless mode).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderError, type GenerateRequest, type StreamEvent } from '@jarvis/contracts';
import { GeminiAdapter } from '../src/adapters/gemini.ts';

type Call = { url: string; init: RequestInit; body: any };

function fakeFetch(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const call = { url, init: init ?? {}, body };
    calls.push(call);
    return respond(call);
  };
  return { fetchImpl, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const sse = (events: { event: string; data: unknown }[]) =>
  new Response(events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

const baseRequest: GenerateRequest = {
  modelId: 'gemini-3.8-flash',
  system: 'You are JARVIS.',
  messages: [{ role: 'user', content: 'Hello' }],
  maxOutputTokens: 256,
};

const interaction = (over: Record<string, unknown> = {}) => ({
  object: 'interaction',
  id: 'v1_abc',
  status: 'completed',
  model: 'gemini-3.8-flash',
  outputs: [{ type: 'model_output', content: [{ type: 'text', text: 'Hi there' }] }],
  usage: { total_input_tokens: 11, total_output_tokens: 3, total_cached_tokens: 0, total_thought_tokens: 5, total_tokens: 19 },
  ...over,
});

describe('GeminiAdapter request mapping', () => {
  it('posts to /v1beta/interactions with the key only in x-goog-api-key, stateless', async () => {
    const f = fakeFetch(() => json(200, interaction()));
    const a = new GeminiAdapter({ apiKey: 'AIza-TEST', fetch: f.fetchImpl });
    const res = await a.generate(baseRequest);

    const call = f.calls[0]!;
    assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers['x-goog-api-key'], 'AIza-TEST');
    assert.equal(headers['content-type'], 'application/json');
    assert.ok(!JSON.stringify(call.body).includes('AIza-TEST'));
    assert.ok(!call.url.includes('AIza-TEST'), 'key must never be in the URL');
    assert.equal(call.body.store, false, 'JARVIS stores its own history (spec Module 03)');
    assert.equal(call.body.stream, undefined);
    assert.equal(res.requestId, 'v1_abc');
  });

  it('maps model, system_instruction, user input steps and generation_config', async () => {
    const f = fakeFetch(() => json(200, interaction()));
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await a.generate({ ...baseRequest, temperature: 0.2, effort: 'low' });
    const b = f.calls[0]!.body;
    assert.equal(b.model, 'gemini-3.8-flash');
    assert.equal(b.system_instruction, 'You are JARVIS.');
    assert.deepEqual(b.input, [{ type: 'user_input', content: [{ type: 'text', text: 'Hello' }] }]);
    assert.deepEqual(b.generation_config, { max_output_tokens: 256, temperature: 0.2, thinking_level: 'low' });
  });

  it('declares function tools flat with type function, and never forces tool choice', async () => {
    const f = fakeFetch(() => json(200, interaction()));
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const schema = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] };
    await a.generate({ ...baseRequest, tools: [{ name: 'get_weather', description: 'Weather', inputSchema: schema }] });
    const b = f.calls[0]!.body;
    assert.deepEqual(b.tools, [{ type: 'function', name: 'get_weather', description: 'Weather', parameters: schema }]);
    assert.equal(b.generation_config?.tool_choice, undefined);
  });

  it('requests JSON output through response_format', async () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
    const f = fakeFetch(() => json(200, interaction({ outputs: [{ type: 'model_output', content: [{ type: 'text', text: '{"ok":true}' }] }] })));
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const res = await a.generate({ ...baseRequest, outputSchema: schema });
    assert.deepEqual(f.calls[0]!.body.response_format, { type: 'text', mime_type: 'application/json', schema });
    assert.equal(res.text, '{"ok":true}');
  });

  it('maps a multi-turn history with images, documents, tool calls and tool results to steps', async () => {
    const f = fakeFetch(() => json(200, interaction()));
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await a.generate({
      ...baseRequest,
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image', mediaType: 'image/png', data: 'AAAA' }, { type: 'document', mediaType: 'application/pdf', data: 'BBBB' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Checking.' }, { type: 'tool_call', id: 'call_1', name: 'get_weather', input: { city: 'Pune' } }] },
        { role: 'user', content: [{ type: 'tool_result', toolCallId: 'call_1', content: '31C', isError: false }] },
        { role: 'assistant', content: 'It is 31C.' },
      ],
    });
    const input = f.calls[0]!.body.input;
    assert.deepEqual(input[0], {
      type: 'user_input',
      content: [
        { type: 'text', text: 'Look' },
        { type: 'image', data: 'AAAA', mime_type: 'image/png' },
        { type: 'document', data: 'BBBB', mime_type: 'application/pdf' },
      ],
    });
    assert.deepEqual(input[1], { type: 'model_output', content: [{ type: 'text', text: 'Checking.' }] });
    assert.deepEqual(input[2], { type: 'function_call', id: 'call_1', name: 'get_weather', arguments: { city: 'Pune' } });
    assert.deepEqual(input[3], { type: 'function_result', call_id: 'call_1', name: 'get_weather', result: [{ type: 'text', text: '31C' }] });
    assert.deepEqual(input[4], { type: 'model_output', content: [{ type: 'text', text: 'It is 31C.' }] });
  });

  it('marks failed tool results with is_error', async () => {
    const f = fakeFetch(() => json(200, interaction()));
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await a.generate({ ...baseRequest, messages: [{ role: 'user', content: [{ type: 'tool_result', toolCallId: 'c', content: 'boom', isError: true }] }] });
    assert.equal(f.calls[0]!.body.input[0].is_error, true);
  });
});

describe('GeminiAdapter response mapping', () => {
  it('returns text, tool calls, stop reason and usage; thought tokens count as output', async () => {
    const f = fakeFetch(() =>
      json(200, interaction({
        outputs: [
          { type: 'thought', content: [{ type: 'text', text: 'hmm' }] },
          { type: 'model_output', content: [{ type: 'text', text: 'Checking.' }] },
          { type: 'function_call', id: 'gth1', name: 'get_weather', arguments: { city: 'Pune' } },
        ],
        usage: { total_input_tokens: 100, total_output_tokens: 20, total_cached_tokens: 60, total_thought_tokens: 30, total_tokens: 210 },
      })),
    );
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const res = await a.generate(baseRequest);
    assert.equal(res.text, 'Checking.');
    assert.deepEqual(res.toolCalls, [{ id: 'gth1', name: 'get_weather', input: { city: 'Pune' } }]);
    assert.equal(res.stopReason, 'tool_use');
    assert.deepEqual(res.usage, { inputTokens: 100, outputTokens: 50, cacheWriteTokens: 0, cacheReadTokens: 60 });
    assert.equal(res.modelId, 'gemini-3.8-flash');
  });

  it('maps completed with no tool calls to end_turn, and incomplete statuses to other', async () => {
    const a1 = new GeminiAdapter({ apiKey: 'k', fetch: fakeFetch(() => json(200, interaction())).fetchImpl });
    assert.equal((await a1.generate(baseRequest)).stopReason, 'end_turn');
    const a2 = new GeminiAdapter({ apiKey: 'k', fetch: fakeFetch(() => json(200, interaction({ status: 'incomplete' }))).fetchImpl });
    assert.equal((await a2.generate(baseRequest)).stopReason, 'other');
  });

  it('raises a classified error when the interaction itself failed', async () => {
    const f = fakeFetch(() => json(200, interaction({ status: 'failed', outputs: [], error: { code: 'invalid_request', message: 'bad schema' } })));
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await assert.rejects(a.generate(baseRequest), (e: unknown) => e instanceof ProviderError && e.classification === 'policy_violation');
  });
});

describe('GeminiAdapter streaming', () => {
  it('yields text deltas and tool calls, finishing with usage from interaction.completed', async () => {
    const f = fakeFetch(() =>
      sse([
        { event: 'interaction.created', data: { event_type: 'interaction.created', interaction: { id: 'v1_s', status: 'in_progress', object: 'interaction', model: 'gemini-3.8-flash' } } },
        { event: 'step.delta', data: { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', text: 'thinking...' } } },
        { event: 'step.delta', data: { event_type: 'step.delta', index: 1, delta: { type: 'text', text: 'Okay' } } },
        { event: 'step.delta', data: { event_type: 'step.delta', index: 1, delta: { type: 'text', text: ', checking' } } },
        { event: 'step.delta', data: { event_type: 'step.delta', index: 2, delta: { type: 'function_call', id: 'gth1', name: 'get_weather', arguments: { city: 'Pune' } } } },
        { event: 'interaction.completed', data: {
          event_type: 'interaction.completed',
          interaction: interaction({
            id: 'v1_s',
            outputs: [
              { type: 'model_output', content: [{ type: 'text', text: 'Okay, checking' }] },
              { type: 'function_call', id: 'gth1', name: 'get_weather', arguments: { city: 'Pune' } },
            ],
            usage: { total_input_tokens: 11, total_output_tokens: 90, total_cached_tokens: 4, total_thought_tokens: 245, total_tokens: 350 },
          }),
        } },
      ]),
    );
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const events: StreamEvent[] = [];
    for await (const e of a.stream(baseRequest)) events.push(e);

    assert.equal(f.calls[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/interactions?alt=sse');
    assert.equal(f.calls[0]!.body.stream, true);
    assert.deepEqual(events[0], { type: 'text_delta', text: 'Okay' });
    assert.deepEqual(events[1], { type: 'text_delta', text: ', checking' });
    assert.deepEqual(events[2], { type: 'tool_call_start', id: 'gth1', name: 'get_weather' });
    assert.deepEqual(events[3], { type: 'tool_call_end', toolCall: { id: 'gth1', name: 'get_weather', input: { city: 'Pune' } } });
    const done = events.at(-1)!;
    assert.equal(done.type, 'done');
    if (done.type !== 'done') return;
    assert.equal(done.response.text, 'Okay, checking');
    assert.deepEqual(done.response.toolCalls, [{ id: 'gth1', name: 'get_weather', input: { city: 'Pune' } }]);
    assert.equal(done.response.stopReason, 'tool_use');
    assert.deepEqual(done.response.usage, { inputTokens: 11, outputTokens: 335, cacheWriteTokens: 0, cacheReadTokens: 4 });
    assert.equal(done.response.requestId, 'v1_s');
  });

  it('assembles a function call whose arguments arrive as partial JSON string deltas', async () => {
    const f = fakeFetch(() =>
      sse([
        { event: 'step.delta', data: { event_type: 'step.delta', index: 0, delta: { type: 'function_call', id: 'c9', name: 'f' } } },
        { event: 'step.delta', data: { event_type: 'step.delta', index: 0, delta: { type: 'function_call', arguments: '{"a":' } } },
        { event: 'step.delta', data: { event_type: 'step.delta', index: 0, delta: { type: 'function_call', arguments: '1}' } } },
        { event: 'interaction.completed', data: { event_type: 'interaction.completed', interaction: interaction({ outputs: [{ type: 'function_call', id: 'c9', name: 'f', arguments: { a: 1 } }] }) } },
      ]),
    );
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const events: StreamEvent[] = [];
    for await (const e of a.stream(baseRequest)) events.push(e);
    assert.deepEqual(events[0], { type: 'tool_call_start', id: 'c9', name: 'f' });
    assert.deepEqual(events[1], { type: 'tool_call_delta', id: 'c9', partialJson: '{"a":' });
    assert.deepEqual(events[2], { type: 'tool_call_delta', id: 'c9', partialJson: '1}' });
    assert.deepEqual(events[3], { type: 'tool_call_end', toolCall: { id: 'c9', name: 'f', input: { a: 1 } } });
  });

  it('turns a mid-stream error event into a classified ProviderError', async () => {
    const f = fakeFetch(() => sse([{ event: 'error', data: { event_type: 'error', error: { code: 'gateway_timeout', message: 'Deadline expired' } } }]));
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await assert.rejects(
      async () => { for await (const _ of a.stream(baseRequest)) { /* drain */ } },
      (e: unknown) => e instanceof ProviderError && e.classification === 'network_failure' && e.details.providerErrorType === 'gateway_timeout',
    );
  });

  it('fails cleanly if the stream ends without interaction.completed', async () => {
    const f = fakeFetch(() => sse([{ event: 'step.delta', data: { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'partial' } } }]));
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await assert.rejects(
      async () => { for await (const _ of a.stream(baseRequest)) { /* drain */ } },
      (e: unknown) => e instanceof ProviderError && e.classification === 'network_failure',
    );
  });
});

describe('GeminiAdapter error classification', () => {
  const cases: [number, string, string][] = [
    [400, 'invalid_request', 'policy_violation'],
    [400, 'failed_precondition', 'authentication_failure'],
    [402, 'payment_required', 'quota_exhausted'],
    [403, 'permission_denied', 'authentication_failure'],
    [404, 'model_not_found', 'model_unavailable'],
    [404, 'not_found', 'model_unavailable'],
    [429, 'rate_limit_exceeded', 'rate_limited'],
    [429, 'quota_exceeded', 'quota_exhausted'],
    [429, 'too_many_requests', 'rate_limited'],
    [500, 'api_error', 'provider_internal_error'],
    [503, 'service_unavailable', 'provider_internal_error'],
    [504, 'deadline_exceeded', 'network_failure'],
  ];
  for (const [status, code, expected] of cases) {
    it(`${status} ${code} → ${expected}`, async () => {
      const f = fakeFetch(() => json(status, { error: { code, message: 'x' } }, { 'retry-after': '3' }));
      const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
      await assert.rejects(a.generate(baseRequest), (e: unknown) => {
        assert.ok(e instanceof ProviderError);
        assert.equal(e.classification, expected);
        assert.equal(e.details.status, status);
        assert.equal(e.details.providerErrorType, code);
        assert.equal(e.details.retryAfterSeconds, 3);
        return true;
      });
    });
  }

  it('also understands the Google RPC error shape (numeric code + STATUS string)', async () => {
    const f = fakeFetch(() => json(429, { error: { code: 429, message: 'Quota exceeded for quota metric', status: 'RESOURCE_EXHAUSTED' } }));
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await assert.rejects(a.generate(baseRequest), (e: unknown) => e instanceof ProviderError && e.classification === 'quota_exhausted');
  });

  it('classifies fetch failures as network_failure and redacts the key', async () => {
    const a = new GeminiAdapter({ apiKey: 'AIza-SECRET', fetch: async () => { throw new TypeError('fetch failed AIza-SECRET'); } });
    await assert.rejects(a.generate(baseRequest), (e: unknown) => e instanceof ProviderError && e.classification === 'network_failure' && !e.message.includes('SECRET'));
  });
});

describe('GeminiAdapter models and health', () => {
  it('lists models from /v1beta/models, paginating, keeping only generation-capable ones', async () => {
    const f = fakeFetch((call) =>
      call.url.includes('pageToken=p2')
        ? json(200, { models: [{ name: 'models/gemini-embed', displayName: 'Embed', inputTokenLimit: 2048, outputTokenLimit: 1, supportedGenerationMethods: ['embedContent'] }] })
        : json(200, {
            models: [
              { name: 'models/gemini-3.8-flash', displayName: 'Flash', inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent', 'createInteraction'], thinking: true },
              { name: 'models/gemini-3.8-flash-lite', displayName: 'Lite', inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent'], thinking: false },
            ],
            nextPageToken: 'p2',
          }),
    );
    const a = new GeminiAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const models = await a.listModels();
    assert.equal(f.calls[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
    assert.equal(f.calls.length, 2);
    assert.deepEqual(models.map((m) => m.modelId), ['gemini-3.8-flash', 'gemini-3.8-flash-lite']);
    assert.equal(models[0]!.contextWindow, 1048576);
    assert.ok(models[0]!.capabilities.includes('reasoning'));
    assert.ok(!models[1]!.capabilities.includes('reasoning'));
    for (const c of ['text', 'streaming', 'tool_calling', 'structured_output', 'vision']) assert.ok(models[0]!.capabilities.includes(c as any), c);
  });

  it('validateConnection reports ok or a classified error', async () => {
    const ok = new GeminiAdapter({ apiKey: 'k', fetch: fakeFetch(() => json(200, { models: [] })).fetchImpl });
    assert.equal((await ok.validateConnection()).ok, true);
    const bad = new GeminiAdapter({ apiKey: 'k', fetch: fakeFetch(() => json(403, { error: { code: 'permission_denied', message: 'leaked key' } })).fetchImpl });
    const h = await bad.validateConnection();
    assert.equal(h.ok, false);
    assert.equal(h.error, 'authentication_failure');
  });

  it('supports a custom base URL', async () => {
    const f = fakeFetch(() => json(200, interaction()));
    const a = new GeminiAdapter({ apiKey: 'k', baseUrl: 'http://127.0.0.1:9999/gemini/', fetch: f.fetchImpl });
    await a.generate(baseRequest);
    assert.equal(f.calls[0]!.url, 'http://127.0.0.1:9999/gemini/v1beta/interactions');
  });
});
