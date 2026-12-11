/**
 * OpenAI and OpenAI-compatible adapter: Chat Completions API over fetch.
 * One class serves api.openai.com and every compatible server (Ollama,
 * LM Studio, llama.cpp, vLLM, Groq, OpenRouter, Mistral, GitHub Models...).
 * The provider identity and locality are decided by the connection, not here.
 */
import {
  ProviderError,
  type Capability,
  type ChatMessage,
  type ConnectionHealth,
  type ContentPart,
  type GenerateRequest,
  type GenerateResponse,
  type ModelInfo,
  type ProviderAdapter,
  type ProviderErrorClass,
  type StopReason,
  type StreamEvent,
  type ToolCall,
  type Usage,
} from '@jarvis/contracts';
import { parseSse } from './sse.ts';

const OPENAI_BASE_URL = 'https://api.openai.com/v1/';
const DEFAULT_CAPABILITIES: readonly Capability[] = ['text', 'streaming', 'tool_calling', 'structured_output', 'vision', 'reasoning'];

export interface OpenAiCompatibleAdapterOptions {
  /** Catalog provider id, e.g. 'openai', 'ollama', 'openrouter'. */
  providerId: string;
  /** Defaults to api.openai.com. Must end with the API root, e.g. http://127.0.0.1:11434/v1/ */
  baseUrl?: string;
  /** Optional for local servers. */
  apiKey?: string;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  /** Used for listModels, because /v1/models carries no capability metadata. */
  defaultContextWindow?: number;
  defaultCapabilities?: readonly Capability[];
}

// ---------- Wire types (only what we read) ----------

interface WireUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}
interface WireToolCall { id?: string; type?: string; function?: { name?: string; arguments?: string } }
interface WireMessage { content?: string | null; refusal?: string | null; tool_calls?: WireToolCall[] }
interface WireCompletion {
  id?: string;
  model?: string;
  choices?: { message?: WireMessage; finish_reason?: string | null }[];
  usage?: WireUsage | null;
}
interface WireErrorBody { message?: string; type?: string; code?: string | number | null }

export class OpenAiCompatibleAdapter implements ProviderAdapter {
  readonly providerId: string;
  readonly supportedCapabilities: readonly Capability[] = DEFAULT_CAPABILITIES;

  readonly #baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly #extraHeaders: Record<string, string>;
  readonly #fetch: typeof fetch;
  readonly #defaultContextWindow: number;
  readonly #defaultCapabilities: readonly Capability[];

  constructor(options: OpenAiCompatibleAdapterOptions) {
    this.providerId = options.providerId;
    this.#baseUrl = options.baseUrl ?? OPENAI_BASE_URL;
    this.#apiKey = options.apiKey;
    this.#extraHeaders = options.headers ?? {};
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#defaultContextWindow = options.defaultContextWindow ?? 0;
    this.#defaultCapabilities = options.defaultCapabilities ?? DEFAULT_CAPABILITIES;
  }

  // ---------- Public API ----------

  async validateConnection(): Promise<ConnectionHealth> {
    const started = Date.now();
    try {
      await this.#request('GET', 'models');
      return { ok: true, checkedAt: new Date().toISOString(), latencyMs: Date.now() - started };
    } catch (e) {
      const err = e instanceof ProviderError ? e : this.#wrapUnknown(e);
      return { ok: false, checkedAt: new Date().toISOString(), latencyMs: Date.now() - started, error: err.classification, message: err.message };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const { body } = await this.#request('GET', 'models');
    const data = ((body as { data?: { id?: string }[] }).data ?? []).filter((m) => typeof m.id === 'string');
    return data.map((m) => ({ modelId: m.id!, capabilities: capabilitiesFor(m.id!, this.#defaultCapabilities), contextWindow: this.#defaultContextWindow }));
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const { body, response } = await this.#request('POST', 'chat/completions', this.#buildBody(request), request.signal);
    return this.#toResponse(body as WireCompletion, request.modelId, response.headers.get('x-request-id'));
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    const payload = { ...this.#buildBody(request), stream: true, stream_options: { include_usage: true } };
    const { response } = await this.#request('POST', 'chat/completions', payload, request.signal, true);
    if (!response.body) throw new ProviderError('Empty stream body', 'provider_internal_error', { providerId: this.providerId });
    const requestId = response.headers.get('x-request-id') ?? undefined;

    let modelId = request.modelId;
    let usage: Usage = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
    let finish: string | null = null;
    const textParts: string[] = [];
    const refusalParts: string[] = [];
    const calls = new Map<number, { id: string; name: string; json: string }>();
    const order: number[] = [];

    for await (const msg of parseSse(response.body)) {
      if (msg.data.trim() === '[DONE]') break;
      let chunk: Record<string, unknown>;
      try { chunk = JSON.parse(msg.data); } catch { continue; }

      if (chunk['error']) throw this.#classified(chunk['error'] as WireErrorBody, {});
      if (typeof chunk['model'] === 'string' && chunk['model']) modelId = chunk['model'];
      if (chunk['usage']) usage = toUsage(chunk['usage'] as WireUsage);

      const choice = (chunk['choices'] as { delta?: Record<string, unknown>; finish_reason?: string | null }[] | undefined)?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const delta = choice.delta ?? {};

      if (typeof delta['content'] === 'string' && delta['content']) {
        textParts.push(delta['content']);
        yield { type: 'text_delta', text: delta['content'] };
      }
      if (typeof delta['refusal'] === 'string' && delta['refusal']) refusalParts.push(delta['refusal']);

      for (const tc of (delta['tool_calls'] as (WireToolCall & { index?: number })[] | undefined) ?? []) {
        const index = tc.index ?? 0;
        let call = calls.get(index);
        if (!call) {
          call = { id: tc.id ?? `call_${index}`, name: tc.function?.name ?? '', json: '' };
          calls.set(index, call);
          order.push(index);
          yield { type: 'tool_call_start', id: call.id, name: call.name };
        } else if (tc.function?.name && !call.name) {
          call.name = tc.function.name;
        }
        const args = tc.function?.arguments;
        if (typeof args === 'string' && args !== '') {
          call.json += args;
          yield { type: 'tool_call_delta', id: call.id, partialJson: args };
        }
      }
    }

    const toolCalls: ToolCall[] = [];
    for (const index of order) {
      const c = calls.get(index)!;
      const call: ToolCall = { id: c.id, name: c.name, input: c.json.trim() === '' ? {} : safeJson(c.json) };
      toolCalls.push(call);
      yield { type: 'tool_call_end', toolCall: call };
    }

    const text = textParts.length > 0 ? textParts.join('') : refusalParts.join('');
    const done: GenerateResponse = { text, toolCalls, stopReason: mapFinish(finish, toolCalls.length > 0, refusalParts.length > 0), usage, modelId };
    if (requestId) done.requestId = requestId;
    yield { type: 'done', response: done };
  }

  classifyError(error: unknown): ProviderErrorClass {
    if (error instanceof ProviderError) return error.classification;
    return this.#wrapUnknown(error).classification;
  }

  // ---------- Request building ----------

  #buildBody(request: GenerateRequest): Record<string, unknown> {
    const messages: Record<string, unknown>[] = [];
    if (request.system) messages.push({ role: 'system', content: request.system });
    for (const m of request.messages) messages.push(...toWireMessages(m));

    const body: Record<string, unknown> = { model: request.modelId, messages };
    if (request.maxOutputTokens !== undefined) body['max_completion_tokens'] = request.maxOutputTokens;
    if (request.temperature !== undefined) body['temperature'] = request.temperature;
    if (request.effort) body['reasoning_effort'] = request.effort === 'max' ? 'high' : request.effort;
    if (request.tools && request.tools.length > 0) {
      body['tools'] = request.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.inputSchema, strict: true },
      }));
    }
    if (request.outputSchema) {
      body['response_format'] = { type: 'json_schema', json_schema: { name: 'response', schema: request.outputSchema, strict: true } };
    }
    return body;
  }

  // ---------- Response mapping ----------

  #toResponse(c: WireCompletion, fallbackModel: string, requestId: string | null): GenerateResponse {
    const choice = c.choices?.[0];
    const msg = choice?.message ?? {};
    const toolCalls: ToolCall[] = [];
    for (const tc of msg.tool_calls ?? []) {
      if (!tc.id || !tc.function?.name) continue;
      const args = tc.function.arguments ?? '';
      toolCalls.push({ id: tc.id, name: tc.function.name, input: args.trim() === '' ? {} : safeJson(args) });
    }
    const refused = typeof msg.refusal === 'string' && msg.refusal !== '';
    const res: GenerateResponse = {
      text: msg.content ?? (refused ? msg.refusal! : ''),
      toolCalls,
      stopReason: mapFinish(choice?.finish_reason ?? null, toolCalls.length > 0, refused),
      usage: toUsage(c.usage ?? {}),
      modelId: c.model || fallbackModel,
    };
    if (requestId) res.requestId = requestId;
    return res;
  }

  // ---------- HTTP ----------

  async #request(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
    streaming = false,
  ): Promise<{ body: unknown; response: Response }> {
    const url = new URL(path, this.#baseUrl).href;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: streaming ? 'text/event-stream' : 'application/json',
      ...this.#extraHeaders,
    };
    if (this.#apiKey) headers['authorization'] = `Bearer ${this.#apiKey}`;
    const init: RequestInit = { method, headers };
    if (body) init.body = JSON.stringify(body);
    if (signal) init.signal = signal;

    let response: Response;
    try {
      response = await this.#fetch(url, init);
    } catch (e) {
      throw this.#wrapUnknown(e);
    }

    if (!response.ok) {
      let parsed: { error?: WireErrorBody } | undefined;
      try { parsed = (await response.json()) as { error?: WireErrorBody }; } catch { /* non-JSON error body */ }
      const retry = response.headers.get('retry-after');
      const details: { status: number; requestId?: string; retryAfterSeconds?: number } = { status: response.status };
      const rid = response.headers.get('x-request-id');
      if (rid) details.requestId = rid;
      if (retry && !Number.isNaN(Number(retry))) details.retryAfterSeconds = Number(retry);
      throw this.#classified(parsed?.error ?? { message: response.statusText }, details);
    }

    if (streaming) return { body: undefined, response };
    return { body: await response.json(), response };
  }

  #classified(e: WireErrorBody, details: { status?: number; requestId?: string; retryAfterSeconds?: number }): ProviderError {
    const code = e.code != null ? String(e.code) : undefined;
    const type = e.type ?? (details.status !== undefined ? `http_${details.status}` : 'unknown');
    const label = code ?? type;
    return new ProviderError(`${this.providerId} ${label}: ${e.message ?? ''}`, classify(type, code, details.status), {
      providerId: this.providerId,
      providerErrorType: label,
      ...details,
    });
  }

  #wrapUnknown(e: unknown): ProviderError {
    const name = e instanceof Error ? e.name : 'UnknownError';
    let msg = e instanceof Error ? e.message : String(e);
    if (this.#apiKey) msg = msg.split(this.#apiKey).join('[redacted]');
    return new ProviderError(`${this.providerId} request failed (${name}): ${msg}`, 'network_failure', { providerId: this.providerId });
  }
}

// ---------- Helpers ----------

/** Spec 5.10 stage 7. OpenAI distinguishes quota from rate limit via type/code, both on 429. */
function classify(type: string, code: string | undefined, status?: number): ProviderErrorClass {
  const c = (code ?? '').toLowerCase();
  const t = type.toLowerCase();
  if (t === 'insufficient_quota' || c === 'insufficient_quota' || /credit_balance|spend_limit|usage_limit|billing/.test(c)) return 'quota_exhausted';
  if (c === 'invalid_api_key' || t === 'authentication_error' || t === 'permission_error') return 'authentication_failure';
  if (c === 'model_not_found' || t === 'not_found_error') return 'model_unavailable';
  if (t === 'rate_limit_error' || c === 'rate_limit_exceeded' || c === 'slow_down') return 'rate_limited';
  if (t === 'service_unavailable_error' || c === 'server_is_overloaded' || t === 'server_error') return 'provider_internal_error';
  if (t === 'timeout_error' || c === 'timeout') return 'network_failure';

  switch (status) {
    case 401: case 403: return 'authentication_failure';
    case 402: return 'quota_exhausted';
    case 404: return 'model_unavailable';
    case 408: case 504: return 'network_failure';
    case 429: return 'rate_limited';
  }
  if (status !== undefined && status >= 500) return 'provider_internal_error';
  return 'policy_violation';
}

function mapFinish(raw: string | null, hasToolCalls: boolean, refused: boolean): StopReason {
  if (refused || raw === 'content_filter') return 'refusal';
  switch (raw) {
    case 'stop': return hasToolCalls ? 'tool_use' : 'end_turn';
    case 'length': return 'max_tokens';
    case 'tool_calls': case 'function_call': return 'tool_use';
    case null: return hasToolCalls ? 'tool_use' : 'end_turn';
    default: return 'other';
  }
}

function toUsage(u: WireUsage): Usage {
  return {
    inputTokens: u.prompt_tokens ?? 0,
    outputTokens: u.completion_tokens ?? 0,
    cacheWriteTokens: 0,
    cacheReadTokens: u.prompt_tokens_details?.cached_tokens ?? 0,
  };
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return { _unparsed: s }; }
}

/** One ChatMessage may become several wire messages (tool results are separate 'tool' messages). */
function toWireMessages(m: ChatMessage): Record<string, unknown>[] {
  const parts: ContentPart[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
  const out: Record<string, unknown>[] = [];

  if (m.role === 'user') {
    const content: Record<string, unknown>[] = [];
    const flush = () => {
      if (content.length === 0) return;
      const onlyText = content.length === 1 && content[0]!['type'] === 'text';
      out.push({ role: 'user', content: onlyText ? content[0]!['text'] : [...content] });
      content.length = 0;
    };
    for (const p of parts) {
      switch (p.type) {
        case 'text': content.push({ type: 'text', text: p.text }); break;
        case 'image': content.push({ type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } }); break;
        case 'document': content.push({ type: 'file', file: { filename: 'document.pdf', file_data: `data:${p.mediaType};base64,${p.data}` } }); break;
        case 'tool_result': flush(); out.push({ role: 'tool', tool_call_id: p.toolCallId, content: p.content }); break;
        case 'tool_call': break; // not valid in a user turn
      }
    }
    flush();
    return out;
  }

  const text: string[] = [];
  const toolCalls: Record<string, unknown>[] = [];
  for (const p of parts) {
    if (p.type === 'text') text.push(p.text);
    else if (p.type === 'tool_call') toolCalls.push({ id: p.id, type: 'function', function: { name: p.name, arguments: JSON.stringify(p.input ?? {}) } });
  }
  const msg: Record<string, unknown> = { role: 'assistant', content: text.length > 0 ? text.join('') : null };
  if (toolCalls.length > 0) msg['tool_calls'] = toolCalls;
  out.push(msg);
  return out;
}

/**
 * /v1/models lists every model on the account with no capability metadata,
 * including ones that cannot hold a chat: speech, transcription, embeddings,
 * images, moderation, realtime/audio sessions, and Responses-only codex
 * models. Without this, routing could pick `tts-1` for a chat. Those families
 * are listed (the account has them) but never claim chat capabilities;
 * embedding models keep only `embeddings`.
 */
const NON_CHAT_MODEL = /^(tts-|whisper|dall-e|gpt-image|chatgpt-image|omni-moderation|text-moderation|gpt-realtime|gpt-audio|gpt-live|babbage|davinci|computer-use)|(-tts|-transcribe|transcribe-|-codex)(-|$)|^gpt-transcribe/;
const EMBEDDING_MODEL = /(^|-)embedding(-|$)|^text-embedding/;

export function capabilitiesFor(modelId: string, defaults: readonly Capability[]): Capability[] {
  if (EMBEDDING_MODEL.test(modelId)) return ['embeddings'];
  if (NON_CHAT_MODEL.test(modelId)) return [];
  return [...defaults];
}
