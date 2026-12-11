/**
 * Anthropic (Claude) adapter: Messages API over fetch, API version 2026-10-21.
 * Spec 5.7.1. Zero dependencies; the key is used only in the x-api-key header.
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

export const ANTHROPIC_PROVIDER_ID = 'anthropic';
const API_VERSION = '2026-10-21';
const DEFAULT_BASE_URL = 'https://api.anthropic.com/';
const DEFAULT_MAX_TOKENS = 4096;

export interface AnthropicAdapterOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Extra headers, e.g. anthropic-workspace-id. */
  headers?: Record<string, string>;
}

// ---------- Wire types (only what we read) ----------

interface WireUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}
type WireBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: string; [k: string]: unknown };
interface WireMessage {
  id: string;
  model: string;
  content: WireBlock[];
  stop_reason: string | null;
  usage: WireUsage;
}
interface WireError {
  type: 'error';
  error: { type: string; message: string };
  request_id?: string;
}

export class AnthropicAdapter implements ProviderAdapter {
  readonly providerId = ANTHROPIC_PROVIDER_ID;
  readonly supportedCapabilities: readonly Capability[] = [
    'text', 'streaming', 'tool_calling', 'structured_output', 'vision', 'reasoning',
  ];

  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #extraHeaders: Record<string, string>;

  constructor(options: AnthropicAdapterOptions) {
    this.#apiKey = options.apiKey;
    this.#baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#extraHeaders = options.headers ?? {};
  }

  // ---------- Public API ----------

  async validateConnection(): Promise<ConnectionHealth> {
    const started = Date.now();
    try {
      await this.#request('GET', 'v1/models?limit=1');
      return { ok: true, checkedAt: new Date().toISOString(), latencyMs: Date.now() - started };
    } catch (e) {
      const err = e instanceof ProviderError ? e : this.#wrapUnknown(e);
      return { ok: false, checkedAt: new Date().toISOString(), latencyMs: Date.now() - started, error: err.classification, message: err.message };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const { body } = await this.#request('GET', 'v1/models?limit=1000');
    const data = (body as { data?: unknown[] }).data ?? [];
    const models: ModelInfo[] = [];
    for (const raw of data) {
      const m = raw as { id: string; lifecycle?: string; max_input_tokens?: number | null; capabilities?: Record<string, { supported?: boolean }> | null };
      if (m.lifecycle === 'retired') continue;
      const caps: Capability[] = ['text', 'streaming', 'tool_calling'];
      const c = m.capabilities ?? {};
      if (c['structured_outputs']?.supported) caps.push('structured_output');
      if (c['image_input']?.supported || c['pdf_input']?.supported) caps.push('vision');
      if (c['thinking']?.supported) caps.push('reasoning');
      models.push({ modelId: m.id, capabilities: caps, contextWindow: m.max_input_tokens ?? 0 });
    }
    return models;
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const { body, response } = await this.#request('POST', 'v1/messages', this.#buildBody(request), request.signal);
    return this.#toResponse(body as WireMessage, response.headers.get('request-id'));
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    const { response } = await this.#request('POST', 'v1/messages', { ...this.#buildBody(request), stream: true }, request.signal, true);
    if (!response.body) throw new ProviderError('Empty stream body', 'provider_internal_error', { providerId: this.providerId });
    const requestId = response.headers.get('request-id') ?? undefined;

    let modelId = request.modelId;
    let usage: Usage = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
    let stopReason: StopReason = 'other';
    const textParts: string[] = [];
    const toolCalls: ToolCall[] = [];
    const openTools = new Map<number, { id: string; name: string; json: string }>();

    for await (const msg of parseSse(response.body)) {
      let data: Record<string, unknown>;
      try { data = JSON.parse(msg.data); } catch { continue; }

      switch (msg.event) {
        case 'message_start': {
          const m = data['message'] as Partial<WireMessage> | undefined;
          if (m?.model) modelId = m.model;
          if (m?.usage) usage = mergeUsage(usage, m.usage);
          break;
        }
        case 'content_block_start': {
          const index = data['index'] as number;
          const block = data['content_block'] as WireBlock;
          if (block.type === 'tool_use') {
            const b = block as { id: string; name: string };
            openTools.set(index, { id: b.id, name: b.name, json: '' });
            yield { type: 'tool_call_start', id: b.id, name: b.name };
          }
          break;
        }
        case 'content_block_delta': {
          const index = data['index'] as number;
          const delta = data['delta'] as { type: string; text?: string; partial_json?: string };
          if (delta.type === 'text_delta' && delta.text) {
            textParts.push(delta.text);
            yield { type: 'text_delta', text: delta.text };
          } else if (delta.type === 'input_json_delta') {
            const t = openTools.get(index);
            if (t && delta.partial_json) {
              t.json += delta.partial_json;
              yield { type: 'tool_call_delta', id: t.id, partialJson: delta.partial_json };
            }
          }
          break;
        }
        case 'content_block_stop': {
          const index = data['index'] as number;
          const t = openTools.get(index);
          if (t) {
            openTools.delete(index);
            const call: ToolCall = { id: t.id, name: t.name, input: t.json.trim() === '' ? {} : safeJson(t.json) };
            toolCalls.push(call);
            yield { type: 'tool_call_end', toolCall: call };
          }
          break;
        }
        case 'message_delta': {
          const d = data['delta'] as { stop_reason?: string | null } | undefined;
          if (d?.stop_reason) stopReason = mapStopReason(d.stop_reason);
          if (data['usage']) usage = mergeUsage(usage, data['usage'] as WireUsage);
          break;
        }
        case 'error': {
          const e = data as unknown as WireError;
          const rid = e.request_id ?? requestId;
          throw this.#classified(e.error.type, e.error.message, rid ? { requestId: rid } : {});
        }
        default:
          break; // ping, message_stop, and unknown future events
      }
    }

    const done: GenerateResponse = { text: textParts.join(''), toolCalls, stopReason, usage, modelId };
    if (requestId) done.requestId = requestId;
    yield { type: 'done', response: done };
  }

  async countTokens(request: GenerateRequest): Promise<number> {
    const body = this.#buildBody(request);
    delete (body as { max_tokens?: number }).max_tokens;
    const { body: res } = await this.#request('POST', 'v1/messages/count_tokens', body, request.signal);
    return (res as { input_tokens: number }).input_tokens;
  }

  classifyError(error: unknown): ProviderErrorClass {
    if (error instanceof ProviderError) return error.classification;
    return this.#wrapUnknown(error).classification;
  }

  // ---------- Request building ----------

  #buildBody(request: GenerateRequest): Record<string, unknown> {
    const cache = request.cacheStablePrefix !== false;
    const body: Record<string, unknown> = {
      model: request.modelId,
      max_tokens: request.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
      messages: request.messages.map(toWireMessage),
    };
    if (request.system) {
      const block: Record<string, unknown> = { type: 'text', text: request.system };
      if (cache) block['cache_control'] = { type: 'ephemeral' };
      body['system'] = [block];
    }
    if (request.tools && request.tools.length > 0) {
      body['tools'] = request.tools.map((t, i) => {
        const tool: Record<string, unknown> = { name: t.name, description: t.description, input_schema: t.inputSchema, strict: true };
        if (cache && i === request.tools!.length - 1) tool['cache_control'] = { type: 'ephemeral' };
        return tool;
      });
    }
    if (request.temperature !== undefined) body['temperature'] = request.temperature;
    const outputConfig: Record<string, unknown> = {};
    if (request.outputSchema) outputConfig['format'] = { type: 'json_schema', schema: request.outputSchema };
    if (request.effort) outputConfig['effort'] = request.effort;
    if (Object.keys(outputConfig).length > 0) body['output_config'] = outputConfig;
    return body;
  }

  // ---------- Response mapping ----------

  #toResponse(m: WireMessage, requestId: string | null): GenerateResponse {
    const textParts: string[] = [];
    const toolCalls: ToolCall[] = [];
    for (const block of m.content ?? []) {
      if (block.type === 'text') textParts.push((block as { text: string }).text);
      else if (block.type === 'tool_use') {
        const b = block as { id: string; name: string; input: unknown };
        toolCalls.push({ id: b.id, name: b.name, input: b.input });
      }
    }
    const res: GenerateResponse = {
      text: textParts.join(''),
      toolCalls,
      stopReason: mapStopReason(m.stop_reason),
      usage: mergeUsage({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 }, m.usage ?? {}),
      modelId: m.model,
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
      'x-api-key': this.#apiKey,
      'anthropic-version': API_VERSION,
      'content-type': 'application/json',
      accept: streaming ? 'text/event-stream' : 'application/json',
      ...this.#extraHeaders,
    };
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
      let parsed: WireError | undefined;
      try { parsed = (await response.json()) as WireError; } catch { /* non-JSON error body */ }
      const type = parsed?.error?.type ?? `http_${response.status}`;
      const message = parsed?.error?.message ?? response.statusText;
      const retry = response.headers.get('retry-after');
      const details: { status: number; requestId?: string; retryAfterSeconds?: number } = { status: response.status };
      const rid = parsed?.request_id ?? response.headers.get('request-id');
      if (rid) details.requestId = rid;
      if (retry && !Number.isNaN(Number(retry))) details.retryAfterSeconds = Number(retry);
      throw this.#classified(type, message, details);
    }

    if (streaming) return { body: undefined, response };
    return { body: await response.json(), response };
  }

  #classified(
    providerErrorType: string,
    message: string,
    details: { status?: number; requestId?: string; retryAfterSeconds?: number },
  ): ProviderError {
    return new ProviderError(`Anthropic ${providerErrorType}: ${message}`, classify(providerErrorType, message, details.status), {
      providerId: this.providerId,
      providerErrorType,
      ...details,
    });
  }

  #wrapUnknown(e: unknown): ProviderError {
    const name = e instanceof Error ? e.name : 'UnknownError';
    const msg = e instanceof Error ? e.message : String(e);
    const safe = msg.split(this.#apiKey).join('[redacted]');
    return new ProviderError(`Anthropic request failed (${name}): ${safe}`, 'network_failure', { providerId: this.providerId });
  }
}

// ---------- Helpers ----------

/** Spec 5.10 stage 7 classification. */
function classify(type: string, message: string, status?: number): ProviderErrorClass {
  switch (type) {
    case 'authentication_error':
    case 'permission_error':
      return 'authentication_failure';
    case 'billing_error':
      return 'quota_exhausted';
    case 'rate_limit_error':
      return 'rate_limited';
    case 'not_found_error':
      return 'model_unavailable';
    case 'overloaded_error':
    case 'api_error':
      return 'provider_internal_error';
    case 'timeout_error':
      return 'network_failure';
    case 'invalid_request_error':
      return /spend limit/i.test(message) ? 'quota_exhausted' : 'policy_violation';
    case 'request_too_large':
    case 'conflict_error':
      return 'policy_violation';
  }
  if (status !== undefined && status >= 500) return 'provider_internal_error';
  if (status === 429) return 'rate_limited';
  return 'policy_violation';
}

function mapStopReason(raw: string | null | undefined): StopReason {
  switch (raw) {
    case 'end_turn': case 'max_tokens': case 'tool_use': case 'stop_sequence': case 'refusal':
      return raw;
    default:
      return 'other';
  }
}

function mergeUsage(current: Usage, wire: WireUsage): Usage {
  return {
    inputTokens: wire.input_tokens ?? current.inputTokens,
    outputTokens: wire.output_tokens ?? current.outputTokens,
    cacheWriteTokens: wire.cache_creation_input_tokens ?? current.cacheWriteTokens,
    cacheReadTokens: wire.cache_read_input_tokens ?? current.cacheReadTokens,
  };
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return { _unparsed: s }; }
}

function toWireMessage(m: ChatMessage): { role: string; content: unknown[] } {
  const parts: ContentPart[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
  return { role: m.role, content: parts.map(toWireBlock) };
}

function toWireBlock(p: ContentPart): unknown {
  switch (p.type) {
    case 'text':
      return { type: 'text', text: p.text };
    case 'image':
      return { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } };
    case 'document':
      return { type: 'document', source: { type: 'base64', media_type: p.mediaType, data: p.data } };
    case 'tool_call':
      return { type: 'tool_use', id: p.id, name: p.name, input: p.input };
    case 'tool_result': {
      const block: Record<string, unknown> = { type: 'tool_result', tool_use_id: p.toolCallId, content: p.content };
      if (p.isError) block['is_error'] = true;
      return block;
    }
  }
}
