/**
 * P1-03 Anthropic adapter. Contract tests against a fake fetch; no network, no keys.
 * Wire shapes follow the Claude Messages API docs (API version 2026-10-21).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderError, type GenerateRequest, type StreamEvent } from '@jarvis/contracts';
import { AnthropicAdapter } from '../src/adapters/anthropic.ts';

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
    headers: { 'content-type': 'text/event-stream', 'request-id': 'req_stream' },
  });

const baseRequest: GenerateRequest = {
  modelId: 'claude-sonnet-5',
  system: 'You are JARVIS.',
  messages: [{ role: 'user', content: 'Hello' }],
  maxOutputTokens: 256,
};

const messageBody = (over: Record<string, unknown> = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-sonnet-5',
  content: [{ type: 'text', text: 'Hi there' }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 12, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  ...over,
});

describe('AnthropicAdapter request mapping', () => {
  it('sends the right headers, never leaking the key anywhere but x-api-key', async () => {
    const f = fakeFetch(() => json(200, messageBody(), { 'request-id': 'req_abc' }));
    const a = new AnthropicAdapter({ apiKey: 'sk-ant-TEST', fetch: f.fetchImpl });
    const res = await a.generate(baseRequest);

    const call = f.calls[0]!;
    assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers['x-api-key'], 'sk-ant-TEST');
    assert.equal(headers['anthropic-version'], '2026-10-21');
    assert.equal(headers['content-type'], 'application/json');
    assert.ok(!JSON.stringify(call.body).includes('sk-ant-TEST'));
    assert.equal(res.requestId, 'req_abc');
  });

  it('maps system, messages and max_tokens, and caches the stable prefix by default', async () => {
    const f = fakeFetch(() => json(200, messageBody()));
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await a.generate(baseRequest);
    const b = f.calls[0]!.body;
    assert.equal(b.model, 'claude-sonnet-5');
    assert.equal(b.max_tokens, 256);
    assert.deepEqual(b.system, [{ type: 'text', text: 'You are JARVIS.', cache_control: { type: 'ephemeral' } }]);
    assert.deepEqual(b.messages, [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }]);
    assert.equal(b.stream, undefined);
  });

  it('puts the cache breakpoint on the last tool when tools are present, and sets strict tools', async () => {
    const f = fakeFetch(() => json(200, messageBody()));
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await a.generate({
      ...baseRequest,
      tools: [
        { name: 'get_weather', description: 'Weather', inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false } },
        { name: 'get_time', description: 'Time', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      ],
    });
    const b = f.calls[0]!.body;
    assert.equal(b.tools.length, 2);
    assert.equal(b.tools[0].cache_control, undefined);
    assert.deepEqual(b.tools[1].cache_control, { type: 'ephemeral' });
    assert.equal(b.tools[0].input_schema.type, 'object');
    assert.equal(b.tools[0].strict, true);
    // No forced tool use: newest models reject tool_choice any/tool.
    assert.equal(b.tool_choice, undefined);
  });

  it('does not add cache_control when cacheStablePrefix is false', async () => {
    const f = fakeFetch(() => json(200, messageBody()));
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await a.generate({ ...baseRequest, cacheStablePrefix: false });
    assert.deepEqual(f.calls[0]!.body.system, [{ type: 'text', text: 'You are JARVIS.' }]);
  });

  it('requests structured output through output_config.format json_schema and parses it', async () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
    const f = fakeFetch(() => json(200, messageBody({ content: [{ type: 'text', text: '{"ok":true}' }] })));
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const res = await a.generate({ ...baseRequest, outputSchema: schema });
    assert.deepEqual(f.calls[0]!.body.output_config, { format: { type: 'json_schema', schema } });
    assert.equal(res.text, '{"ok":true}');
  });

  it('maps effort to output_config.effort', async () => {
    const f = fakeFetch(() => json(200, messageBody()));
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await a.generate({ ...baseRequest, effort: 'high' });
    assert.equal(f.calls[0]!.body.output_config.effort, 'high');
  });

  it('maps image, document, tool_call and tool_result parts to Anthropic content blocks', async () => {
    const f = fakeFetch(() => json(200, messageBody()));
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await a.generate({
      ...baseRequest,
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image', mediaType: 'image/png', data: 'AAAA' }, { type: 'document', mediaType: 'application/pdf', data: 'BBBB' }] },
        { role: 'assistant', content: [{ type: 'tool_call', id: 'toolu_1', name: 'get_weather', input: { city: 'Pune' } }] },
        { role: 'user', content: [{ type: 'tool_result', toolCallId: 'toolu_1', content: '31C', isError: false }] },
      ],
    });
    const m = f.calls[0]!.body.messages;
    assert.deepEqual(m[0].content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
    assert.deepEqual(m[0].content[2], { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BBBB' } });
    assert.deepEqual(m[1].content[0], { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Pune' } });
    assert.deepEqual(m[2].content[0], { type: 'tool_result', tool_use_id: 'toolu_1', content: '31C' });
  });
});

describe('AnthropicAdapter response mapping', () => {
  it('returns text, tool calls, stop reason and usage including cache fields', async () => {
    const f = fakeFetch(() =>
      json(200, messageBody({
        content: [
          { type: 'text', text: 'Checking.' },
          { type: 'tool_use', id: 'toolu_9', name: 'get_weather', input: { city: 'Pune' } },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 400, cache_read_input_tokens: 1800 },
      })),
    );
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const res = await a.generate(baseRequest);
    assert.equal(res.text, 'Checking.');
    assert.deepEqual(res.toolCalls, [{ id: 'toolu_9', name: 'get_weather', input: { city: 'Pune' } }]);
    assert.equal(res.stopReason, 'tool_use');
    assert.deepEqual(res.usage, { inputTokens: 100, outputTokens: 20, cacheWriteTokens: 400, cacheReadTokens: 1800 });
    assert.equal(res.modelId, 'claude-sonnet-5');
  });

  it('ignores thinking blocks and unknown block types in content', async () => {
    const f = fakeFetch(() =>
      json(200, messageBody({ content: [{ type: 'thinking', thinking: 'hmm', signature: 'x' }, { type: 'future_block' }, { type: 'text', text: 'A' }] })),
    );
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const res = await a.generate(baseRequest);
    assert.equal(res.text, 'A');
  });
});

describe('AnthropicAdapter streaming', () => {
  it('yields text deltas, assembles tool calls from input_json_delta, and ends with cumulative usage', async () => {
    const f = fakeFetch(() =>
      sse([
        { event: 'message_start', data: { type: 'message_start', message: { id: 'msg_s', type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, usage: { input_tokens: 472, output_tokens: 2, cache_read_input_tokens: 400, cache_creation_input_tokens: 0 } } } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
        { event: 'ping', data: { type: 'ping' } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Okay' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ', checking' } } },
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
        { event: 'content_block_start', data: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_01', name: 'get_weather', input: {} } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"city":' } } },
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: ' "Pune"}' } } },
        { event: 'content_block_stop', data: { type: 'content_block_stop', index: 1 } },
        { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 89 } } },
        { event: 'message_stop', data: { type: 'message_stop' } },
      ]),
    );
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const events: StreamEvent[] = [];
    for await (const e of a.stream(baseRequest)) events.push(e);

    assert.equal(f.calls[0]!.body.stream, true);
    assert.deepEqual(events[0], { type: 'text_delta', text: 'Okay' });
    assert.deepEqual(events[1], { type: 'text_delta', text: ', checking' });
    assert.deepEqual(events[2], { type: 'tool_call_start', id: 'toolu_01', name: 'get_weather' });
    assert.deepEqual(events[3], { type: 'tool_call_delta', id: 'toolu_01', partialJson: '{"city":' });
    assert.deepEqual(events[4], { type: 'tool_call_delta', id: 'toolu_01', partialJson: ' "Pune"}' });
    assert.deepEqual(events[5], { type: 'tool_call_end', toolCall: { id: 'toolu_01', name: 'get_weather', input: { city: 'Pune' } } });
    const done = events.at(-1)!;
    assert.equal(done.type, 'done');
    if (done.type !== 'done') return;
    assert.equal(done.response.text, 'Okay, checking');
    assert.equal(done.response.stopReason, 'tool_use');
    assert.deepEqual(done.response.usage, { inputTokens: 472, outputTokens: 89, cacheWriteTokens: 0, cacheReadTokens: 400 });
    assert.equal(done.response.requestId, 'req_stream');
  });

  it('handles SSE data split across chunks and unknown event types', async () => {
    const text =
      'event: message_start\ndata: {"type":"message_start","message":{"id":"m","model":"claude-sonnet-5","content":[],"usage":{"input_tokens":1,"output_tokens":0}}}\n\n' +
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
      'event: some_new_event\ndata: {"type":"some_new_event"}\n\n' +
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ab"}}\n\n' +
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n' +
      'event: message_stop\ndata: {"type":"message_stop"}\n\n';
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < text.length; i += 7) c.enqueue(enc.encode(text.slice(i, i + 7)));
        c.close();
      },
    });
    const f = fakeFetch(() => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const events: StreamEvent[] = [];
    for await (const e of a.stream(baseRequest)) events.push(e);
    assert.deepEqual(events[0], { type: 'text_delta', text: 'ab' });
    assert.equal(events.at(-1)!.type, 'done');
  });

  it('turns a mid-stream error event into a classified ProviderError', async () => {
    const f = fakeFetch(() =>
      sse([
        { event: 'message_start', data: { type: 'message_start', message: { id: 'm', model: 'claude-sonnet-5', content: [], usage: { input_tokens: 1, output_tokens: 0 } } } },
        { event: 'error', data: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } },
      ]),
    );
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await assert.rejects(
      async () => { for await (const _ of a.stream(baseRequest)) { /* drain */ } },
      (e: unknown) => e instanceof ProviderError && e.classification === 'provider_internal_error' && e.details.providerErrorType === 'overloaded_error',
    );
  });
});

describe('AnthropicAdapter error classification', () => {
  const cases: [number, string, string, Record<string, string>?][] = [
    [401, 'authentication_error', 'authentication_failure'],
    [403, 'permission_error', 'authentication_failure'],
    [402, 'billing_error', 'quota_exhausted'],
    [429, 'rate_limit_error', 'rate_limited', { 'retry-after': '7' }],
    [400, 'invalid_request_error', 'policy_violation'],
    [404, 'not_found_error', 'model_unavailable'],
    [413, 'request_too_large', 'policy_violation'],
    [500, 'api_error', 'provider_internal_error'],
    [504, 'timeout_error', 'network_failure'],
    [529, 'overloaded_error', 'provider_internal_error'],
  ];
  for (const [status, type, expected, headers] of cases) {
    it(`${status} ${type} → ${expected}`, async () => {
      const f = fakeFetch(() => json(status, { type: 'error', error: { type, message: 'x' }, request_id: 'req_e' }, headers));
      const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
      await assert.rejects(a.generate(baseRequest), (e: unknown) => {
        assert.ok(e instanceof ProviderError);
        assert.equal(e.classification, expected);
        assert.equal(e.details.status, status);
        assert.equal(e.details.providerErrorType, type);
        assert.equal(e.details.requestId, 'req_e');
        if (headers?.['retry-after']) assert.equal(e.details.retryAfterSeconds, 7);
        return true;
      });
    });
  }

  it('classifies a spend-limit 400 as quota_exhausted', async () => {
    const f = fakeFetch(() => json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your organization has reached its spend limit.' } }));
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    await assert.rejects(a.generate(baseRequest), (e: unknown) => e instanceof ProviderError && e.classification === 'quota_exhausted');
  });

  it('classifies fetch failures as network_failure and never includes the key in the message', async () => {
    const a = new AnthropicAdapter({ apiKey: 'sk-ant-SECRET', fetch: async () => { throw new TypeError('fetch failed'); } });
    await assert.rejects(a.generate(baseRequest), (e: unknown) => {
      assert.ok(e instanceof ProviderError);
      assert.equal(e.classification, 'network_failure');
      assert.ok(!e.message.includes('SECRET'));
      return true;
    });
    assert.equal(a.classifyError(new TypeError('fetch failed')), 'network_failure');
    assert.equal(a.classifyError(new DOMException('aborted', 'AbortError')), 'network_failure');
  });
});

describe('AnthropicAdapter models, tokens, health', () => {
  it('lists models from /v1/models with capabilities derived from the API', async () => {
    const f = fakeFetch(() =>
      json(200, {
        data: [
          {
            type: 'model', id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5', lifecycle: 'active', max_input_tokens: 200000, max_tokens: 64000,
            capabilities: { image_input: { supported: true }, pdf_input: { supported: true }, structured_outputs: { supported: true }, thinking: { supported: true, types: {} }, batch: { supported: true } },
          },
          { type: 'model', id: 'claude-old', display_name: 'Old', lifecycle: 'retired', max_input_tokens: 100000, max_tokens: 4096, capabilities: null },
        ],
        first_id: 'claude-sonnet-5', last_id: 'claude-old', has_more: false,
      }),
    );
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    const models = await a.listModels();
    assert.equal(f.calls[0]!.url, 'https://api.anthropic.com/v1/models?limit=1000');
    assert.equal(models.length, 1, 'retired models are excluded');
    const m = models[0]!;
    assert.equal(m.modelId, 'claude-sonnet-5');
    assert.equal(m.contextWindow, 200000);
    for (const c of ['text', 'streaming', 'tool_calling', 'structured_output', 'vision', 'reasoning']) assert.ok(m.capabilities.includes(c as any), c);
    assert.ok(!m.capabilities.includes('embeddings'));
    assert.ok(!m.capabilities.includes('audio'));
  });

  it('counts tokens via /v1/messages/count_tokens', async () => {
    const f = fakeFetch(() => json(200, { input_tokens: 14 }));
    const a = new AnthropicAdapter({ apiKey: 'k', fetch: f.fetchImpl });
    assert.equal(await a.countTokens(baseRequest), 14);
    assert.equal(f.calls[0]!.url, 'https://api.anthropic.com/v1/messages/count_tokens');
    assert.equal(f.calls[0]!.body.max_tokens, undefined);
    assert.equal(f.calls[0]!.body.stream, undefined);
  });

  it('validateConnection reports ok on success and a classified error on failure', async () => {
    const ok = new AnthropicAdapter({ apiKey: 'k', fetch: fakeFetch(() => json(200, { data: [], has_more: false })).fetchImpl });
    const h1 = await ok.validateConnection();
    assert.equal(h1.ok, true);
    assert.ok(typeof h1.latencyMs === 'number');

    const bad = new AnthropicAdapter({ apiKey: 'k', fetch: fakeFetch(() => json(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } })).fetchImpl });
    const h2 = await bad.validateConnection();
    assert.equal(h2.ok, false);
    assert.equal(h2.error, 'authentication_failure');
  });

  it('supports a custom base URL for proxies and compatible gateways', async () => {
    const f = fakeFetch(() => json(200, messageBody()));
    const a = new AnthropicAdapter({ apiKey: 'k', baseUrl: 'http://127.0.0.1:9999/anthropic/', fetch: f.fetchImpl });
    await a.generate(baseRequest);
    assert.equal(f.calls[0]!.url, 'http://127.0.0.1:9999/anthropic/v1/messages');
  });
});
