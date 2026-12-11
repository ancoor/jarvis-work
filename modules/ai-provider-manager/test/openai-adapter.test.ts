/**
 * P1-05 OpenAI + OpenAI-compatible adapter. Contract tests against a fake fetch.
 * Wire shapes follow the Chat Completions API; the same adapter serves Ollama,
 * LM Studio, llama.cpp, vLLM, Groq, OpenRouter and other compatible servers.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProviderError, type GenerateRequest, type StreamEvent } from '@jarvis/contracts';
import { OpenAiCompatibleAdapter } from '../src/adapters/openai-compatible.ts';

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

const sseRaw = (lines: string[]) =>
  new Response(lines.map((l) => `data: ${l}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });

const baseRequest: GenerateRequest = {
  modelId: 'gpt-5-mini',
  system: 'You are JARVIS.',
  messages: [{ role: 'user', content: 'Hello' }],
  maxOutputTokens: 256,
};

const completion = (over: Record<string, unknown> = {}) => ({
  id: 'chatcmpl_1',
  object: 'chat.completion',
  model: 'gpt-5-mini-2026',
  choices: [{ index: 0, message: { role: 'assistant', content: 'Hi there' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, prompt_tokens_details: { cached_tokens: 0 } },
  ...over,
});

describe('OpenAiCompatibleAdapter request mapping (OpenAI)', () => {
  it('posts to /v1/chat/completions with a Bearer key only in the header', async () => {
    const f = fakeFetch(() => json(200, completion(), { 'x-request-id': 'req_oa' }));
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'sk-TEST', fetch: f.fetchImpl });
    const res = await a.generate(baseRequest);
    const call = f.calls[0]!;
    assert.equal(call.url, 'https://api.openai.com/v1/chat/completions');
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers['authorization'], 'Bearer sk-TEST');
    assert.ok(!JSON.stringify(call.body).includes('sk-TEST'));
    assert.equal(res.requestId, 'req_oa');
    assert.equal(a.providerId, 'openai');
  });

  it('maps system to a system message, uses max_completion_tokens, temperature and reasoning_effort', async () => {
    const f = fakeFetch(() => json(200, completion()));
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: f.fetchImpl });
    await a.generate({ ...baseRequest, temperature: 0.3, effort: 'max' });
    const b = f.calls[0]!.body;
    assert.equal(b.model, 'gpt-5-mini');
    assert.deepEqual(b.messages[0], { role: 'system', content: 'You are JARVIS.' });
    assert.deepEqual(b.messages[1], { role: 'user', content: 'Hello' });
    assert.equal(b.max_completion_tokens, 256);
    assert.equal(b.max_tokens, undefined);
    assert.equal(b.temperature, 0.3);
    assert.equal(b.reasoning_effort, 'high', 'max is clamped to the highest OpenAI level');
    assert.equal(b.stream, undefined);
  });

  it('declares tools with strict function schemas and never forces tool_choice', async () => {
    const f = fakeFetch(() => json(200, completion()));
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: f.fetchImpl });
    const schema = { type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false };
    await a.generate({ ...baseRequest, tools: [{ name: 'get_weather', description: 'Weather', inputSchema: schema }] });
    const b = f.calls[0]!.body;
    assert.deepEqual(b.tools, [{ type: 'function', function: { name: 'get_weather', description: 'Weather', parameters: schema, strict: true } }]);
    assert.equal(b.tool_choice, undefined);
  });

  it('requests structured output through response_format json_schema', async () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
    const f = fakeFetch(() => json(200, completion({ choices: [{ index: 0, message: { role: 'assistant', content: '{"ok":true}' }, finish_reason: 'stop' }] })));
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: f.fetchImpl });
    const res = await a.generate({ ...baseRequest, outputSchema: schema });
    assert.deepEqual(f.calls[0]!.body.response_format, { type: 'json_schema', json_schema: { name: 'response', schema, strict: true } });
    assert.equal(res.text, '{"ok":true}');
  });

  it('maps images (data URI), documents, assistant tool calls and tool results', async () => {
    const f = fakeFetch(() => json(200, completion()));
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: f.fetchImpl });
    await a.generate({
      ...baseRequest,
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image', mediaType: 'image/png', data: 'AAAA' }, { type: 'document', mediaType: 'application/pdf', data: 'BBBB' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Checking.' }, { type: 'tool_call', id: 'call_1', name: 'get_weather', input: { city: 'Pune' } }] },
        { role: 'user', content: [{ type: 'tool_result', toolCallId: 'call_1', content: '31C' }] },
      ],
    });
    const m = f.calls[0]!.body.messages;
    assert.deepEqual(m[1], {
      role: 'user',
      content: [
        { type: 'text', text: 'Look' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        { type: 'file', file: { filename: 'document.pdf', file_data: 'data:application/pdf;base64,BBBB' } },
      ],
    });
    assert.deepEqual(m[2], {
      role: 'assistant',
      content: 'Checking.',
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Pune"}' } }],
    });
    assert.deepEqual(m[3], { role: 'tool', tool_call_id: 'call_1', content: '31C' });
  });
});

describe('OpenAiCompatibleAdapter response mapping', () => {
  it('returns text, tool calls (arguments parsed), finish reason and usage incl. cached and reasoning tokens', async () => {
    const f = fakeFetch(() =>
      json(200, completion({
        choices: [{
          index: 0,
          message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Pune"}' } }] },
          finish_reason: 'tool_calls',
        }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, prompt_tokens_details: { cached_tokens: 64 }, completion_tokens_details: { reasoning_tokens: 30 } },
      })),
    );
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: f.fetchImpl });
    const res = await a.generate(baseRequest);
    assert.equal(res.text, '');
    assert.deepEqual(res.toolCalls, [{ id: 'call_9', name: 'get_weather', input: { city: 'Pune' } }]);
    assert.equal(res.stopReason, 'tool_use');
    assert.deepEqual(res.usage, { inputTokens: 100, outputTokens: 50, cacheWriteTokens: 0, cacheReadTokens: 64 });
    assert.equal(res.modelId, 'gpt-5-mini-2026');
  });

  it('maps finish reasons: length → max_tokens, content_filter → refusal, and refusal content', async () => {
    const mk = (finish: string, msg: Record<string, unknown>) =>
      new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: fakeFetch(() => json(200, completion({ choices: [{ index: 0, message: { role: 'assistant', ...msg }, finish_reason: finish }] }))).fetchImpl });
    assert.equal((await mk('length', { content: 'trunc' }).generate(baseRequest)).stopReason, 'max_tokens');
    assert.equal((await mk('content_filter', { content: null }).generate(baseRequest)).stopReason, 'refusal');
    const r = await mk('stop', { content: null, refusal: 'I cannot help with that.' }).generate(baseRequest);
    assert.equal(r.stopReason, 'refusal');
    assert.equal(r.text, 'I cannot help with that.');
  });

  it('tolerates servers that omit usage (local runtimes)', async () => {
    const f = fakeFetch(() => json(200, { id: 'x', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }));
    const a = new OpenAiCompatibleAdapter({ providerId: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1/', fetch: f.fetchImpl });
    const res = await a.generate(baseRequest);
    assert.deepEqual(res.usage, { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 });
    assert.equal(res.modelId, 'gpt-5-mini', 'falls back to the requested model when the server omits it');
  });
});

describe('OpenAiCompatibleAdapter streaming', () => {
  it('yields text deltas, assembles tool calls by index, reads usage from the final chunk, stops at [DONE]', async () => {
    const f = fakeFetch(() =>
      sseRaw([
        '{"id":"c1","object":"chat.completion.chunk","model":"gpt-5-mini-2026","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}',
        '{"id":"c1","choices":[{"index":0,"delta":{"content":"Okay"},"finish_reason":null}]}',
        '{"id":"c1","choices":[{"index":0,"delta":{"content":", checking"},"finish_reason":null}]}',
        '{"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":""}}]},"finish_reason":null}]}',
        '{"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":"}}]},"finish_reason":null}]}',
        '{"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Pune\\"}"}}]},"finish_reason":null}]}',
        '{"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        '{"id":"c1","choices":[],"usage":{"prompt_tokens":40,"completion_tokens":12,"total_tokens":52,"prompt_tokens_details":{"cached_tokens":8}}}',
        '[DONE]',
      ]),
    );
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: f.fetchImpl });
    const events: StreamEvent[] = [];
    for await (const e of a.stream(baseRequest)) events.push(e);

    assert.equal(f.calls[0]!.body.stream, true);
    assert.deepEqual(f.calls[0]!.body.stream_options, { include_usage: true });
    assert.deepEqual(events[0], { type: 'text_delta', text: 'Okay' });
    assert.deepEqual(events[1], { type: 'text_delta', text: ', checking' });
    assert.deepEqual(events[2], { type: 'tool_call_start', id: 'call_1', name: 'get_weather' });
    assert.deepEqual(events[3], { type: 'tool_call_delta', id: 'call_1', partialJson: '{"city":' });
    assert.deepEqual(events[4], { type: 'tool_call_delta', id: 'call_1', partialJson: '"Pune"}' });
    assert.deepEqual(events[5], { type: 'tool_call_end', toolCall: { id: 'call_1', name: 'get_weather', input: { city: 'Pune' } } });
    const done = events.at(-1)!;
    assert.equal(done.type, 'done');
    if (done.type !== 'done') return;
    assert.equal(done.response.text, 'Okay, checking');
    assert.equal(done.response.stopReason, 'tool_use');
    assert.equal(done.response.modelId, 'gpt-5-mini-2026');
    assert.deepEqual(done.response.usage, { inputTokens: 40, outputTokens: 12, cacheWriteTokens: 0, cacheReadTokens: 8 });
  });

  it('handles local servers that stream without usage and without [DONE]', async () => {
    const f = fakeFetch(() =>
      sseRaw([
        '{"id":"c","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}]}',
        '{"id":"c","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
      ]),
    );
    const a = new OpenAiCompatibleAdapter({ providerId: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1/', fetch: f.fetchImpl });
    const events: StreamEvent[] = [];
    for await (const e of a.stream(baseRequest)) events.push(e);
    const done = events.at(-1)!;
    assert.ok(done.type === 'done' && done.response.text === 'hi' && done.response.stopReason === 'end_turn');
  });

  it('turns a mid-stream error object into a classified ProviderError', async () => {
    const f = fakeFetch(() => sseRaw(['{"error":{"message":"Rate limit exceeded","type":"rate_limit_error","code":"rate_limit_exceeded"}}']));
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: f.fetchImpl });
    await assert.rejects(
      async () => { for await (const _ of a.stream(baseRequest)) { /* drain */ } },
      (e: unknown) => e instanceof ProviderError && e.classification === 'rate_limited',
    );
  });
});

describe('OpenAiCompatibleAdapter error classification', () => {
  const cases: [number, string | undefined, string | undefined, string][] = [
    [401, 'invalid_request_error', 'invalid_api_key', 'authentication_failure'],
    [403, 'permission_error', undefined, 'authentication_failure'],
    [404, 'invalid_request_error', 'model_not_found', 'model_unavailable'],
    [429, 'rate_limit_error', 'rate_limit_exceeded', 'rate_limited'],
    [429, 'rate_limit_error', 'slow_down', 'rate_limited'],
    [429, 'insufficient_quota', 'insufficient_quota', 'quota_exhausted'],
    [429, 'insufficient_quota', 'credit_balance_exhausted', 'quota_exhausted'],
    [429, 'insufficient_quota', 'project_spend_limit_exceeded', 'quota_exhausted'],
    [402, 'insufficient_quota', undefined, 'quota_exhausted'],
    [400, 'invalid_request_error', 'context_length_exceeded', 'policy_violation'],
    [500, 'server_error', undefined, 'provider_internal_error'],
    [503, 'service_unavailable_error', 'server_is_overloaded', 'provider_internal_error'],
    [504, undefined, undefined, 'network_failure'],
  ];
  for (const [status, type, code, expected] of cases) {
    it(`${status} ${type ?? '-'}/${code ?? '-'} → ${expected}`, async () => {
      const f = fakeFetch(() => json(status, { error: { message: 'x', type, code, param: null } }, { 'retry-after': '2' }));
      const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: f.fetchImpl });
      await assert.rejects(a.generate(baseRequest), (e: unknown) => {
        assert.ok(e instanceof ProviderError);
        assert.equal(e.classification, expected);
        assert.equal(e.details.status, status);
        assert.equal(e.details.retryAfterSeconds, 2);
        return true;
      });
    });
  }

  it('classifies connection refused (local server down) as network_failure with the key redacted', async () => {
    const a = new OpenAiCompatibleAdapter({ providerId: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1/', apiKey: 'lm-SECRET', fetch: async () => { throw new TypeError('fetch failed lm-SECRET ECONNREFUSED'); } });
    await assert.rejects(a.generate(baseRequest), (e: unknown) => e instanceof ProviderError && e.classification === 'network_failure' && !e.message.includes('SECRET'));
  });
});

describe('OpenAiCompatibleAdapter models and health', () => {
  it('lists models from /v1/models using the configured default context window and capabilities', async () => {
    const f = fakeFetch(() => json(200, { object: 'list', data: [{ id: 'llama3.2:3b', object: 'model' }, { id: 'qwen3:14b', object: 'model' }] }));
    const a = new OpenAiCompatibleAdapter({
      providerId: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1/', fetch: f.fetchImpl,
      defaultContextWindow: 32768, defaultCapabilities: ['text', 'streaming', 'tool_calling'],
    });
    const models = await a.listModels();
    assert.equal(f.calls[0]!.url, 'http://127.0.0.1:11434/v1/models');
    assert.deepEqual(models.map((m) => m.modelId), ['llama3.2:3b', 'qwen3:14b']);
    assert.equal(models[0]!.contextWindow, 32768);
    assert.deepEqual(models[0]!.capabilities, ['text', 'streaming', 'tool_calling']);
  });

  it('listModels never offers non-chat models (speech, transcription, embeddings, images, moderation, realtime) as chat models', async () => {
    const ids = [
      'gpt-5-mini', 'gpt-4o', 'o3', 'chat-latest', 'gpt-5-search-api',
      'tts-1', 'tts-1-hd', 'gpt-4o-mini-tts', 'whisper-1', 'gpt-4o-transcribe', 'gpt-transcribe',
      'text-embedding-3-small', 'omni-moderation-latest', 'gpt-image-2', 'chatgpt-image-latest', 'dall-e-3',
      'gpt-realtime', 'gpt-realtime-mini', 'gpt-audio', 'gpt-live-1', 'gpt-5.3-codex',
    ];
    const f = fakeFetch(() => json(200, { data: ids.map((id) => ({ id })) }));
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: f.fetchImpl });
    const models = await a.listModels();
    const chat = models.filter((m) => m.capabilities.includes('text')).map((m) => m.modelId);
    assert.deepEqual(chat, ['gpt-5-mini', 'gpt-4o', 'o3', 'chat-latest', 'gpt-5-search-api']);
    const embed = models.find((m) => m.modelId === 'text-embedding-3-small')!;
    assert.deepEqual(embed.capabilities, ['embeddings'], 'embedding models keep only the embeddings capability');
    assert.deepEqual(models.find((m) => m.modelId === 'tts-1')!.capabilities, [], 'listed (the account has it) but not usable for chat');
  });

  it('works without an API key for local servers', async () => {
    const f = fakeFetch(() => json(200, { data: [] }));
    const a = new OpenAiCompatibleAdapter({ providerId: 'llamacpp', baseUrl: 'http://127.0.0.1:8080/v1/', fetch: f.fetchImpl });
    assert.equal((await a.validateConnection()).ok, true);
    assert.equal((f.calls[0]!.init.headers as Record<string, string>)['authorization'], undefined);
  });

  it('validateConnection reports a classified error on failure', async () => {
    const a = new OpenAiCompatibleAdapter({ providerId: 'openai', apiKey: 'k', fetch: fakeFetch(() => json(401, { error: { message: 'bad', type: 'invalid_request_error', code: 'invalid_api_key' } })).fetchImpl });
    const h = await a.validateConnection();
    assert.equal(h.ok, false);
    assert.equal(h.error, 'authentication_failure');
  });

  it('sends extra headers (e.g. OpenRouter attribution) when configured', async () => {
    const f = fakeFetch(() => json(200, completion()));
    const a = new OpenAiCompatibleAdapter({ providerId: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1/', apiKey: 'k', headers: { 'X-Title': 'JARVIS' }, fetch: f.fetchImpl });
    await a.generate(baseRequest);
    assert.equal((f.calls[0]!.init.headers as Record<string, string>)['X-Title'], 'JARVIS');
    assert.equal(f.calls[0]!.url, 'https://openrouter.ai/api/v1/chat/completions');
  });
});
