/**
 * Google Gemini adapter: Interactions API (v1beta) over fetch, stateless mode.
 * Spec 5.7.2 (primary Free Mode provider). Zero dependencies; the key is sent
 * only in the x-goog-api-key header, never in the URL.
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

export const GEMINI_PROVIDER_ID = 'google-gemini';
const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/';

export interface GeminiAdapterOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

// ---------- Wire types (only what we read) ----------

interface WireUsage {
  total_input_tokens?: number;
  total_output_tokens?: number;
  total_cached_tokens?: number;
  total_thought_tokens?: number;
}
interface WireContent { type: string; text?: string }
interface WireStep {
  type: string;
  content?: WireContent[];
  id?: string;
  name?: string;
  arguments?: unknown;
}
interface WireInteraction {
  id?: string;
  status?: string;
  model?: string;
  outputs?: WireStep[];
  usage?: WireUsage;
  error?: WireErrorBody;
}
interface WireErrorBody { code?: string | number; message?: string; status?: string }

export class GeminiAdapter implements ProviderAdapter {
  readonly providerId = GEMINI_PROVIDER_ID;
  readonly supportedCapabilities: readonly Capability[] = [
    'text', 'streaming', 'tool_calling', 'structured_output', 'vision', 'reasoning',
  ];

  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;

  constructor(options: GeminiAdapterOptions) {
    this.#apiKey = options.apiKey;
    this.#baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  // ---------- Public API ----------

  async validateConnection(): Promise<ConnectionHealth> {
    const started = Date.now();
    try {
      await this.#request('GET', 'v1beta/models?pageSize=1');
      return { ok: true, checkedAt: new Date().toISOString(), latencyMs: Date.now() - started };
    } catch (e) {
      const err = e instanceof ProviderError ? e : this.#wrapUnknown(e);
      return { ok: false, checkedAt: new Date().toISOString(), latencyMs: Date.now() - started, error: err.classification, message: err.message };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const models: ModelInfo[] = [];
    let pageToken: string | undefined;
    do {
      const path = `v1beta/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const { body } = await this.#request('GET', path);
      const page = body as { models?: Record<string, unknown>[]; nextPageToken?: string };
      for (const m of page.models ?? []) {
        const methods = (m['supportedGenerationMethods'] as string[] | undefined) ?? [];
        if (!methods.includes('generateContent') && !methods.includes('createInteraction')) continue;
        const caps: Capability[] = ['text', 'streaming', 'tool_calling', 'structured_output', 'vision'];
        if (m['thinking'] === true) caps.push('reasoning');
        models.push({
          modelId: String(m['name'] ?? '').replace(/^models\//, ''),
          capabilities: caps,
          contextWindow: Number(m['inputTokenLimit'] ?? 0),
        });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    return models;
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    const { body } = await this.#request('POST', 'v1beta/interactions', this.#buildBody(request), request.signal);
    return this.#toResponse(body as WireInteraction, request.modelId);
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    const { response } = await this.#request('POST', 'v1beta/interactions?alt=sse', { ...this.#buildBody(request), stream: true }, request.signal, true);
    if (!response.body) throw new ProviderError('Empty stream body', 'provider_internal_error', { providerId: this.providerId });

    const openCalls = new Map<number, { id: string; name: string; json: string; done: boolean }>();
    let completed: WireInteraction | undefined;

    const finishCall = (index: number): StreamEvent | undefined => {
      const c = openCalls.get(index);
      if (!c || c.done) return undefined;
      c.done = true;
      return { type: 'tool_call_end', toolCall: { id: c.id, name: c.name, input: c.json.trim() === '' ? {} : safeJson(c.json) } };
    };

    for await (const msg of parseSse(response.body)) {
      let data: Record<string, unknown>;
      try { data = JSON.parse(msg.data); } catch { continue; }
      const eventType = (data['event_type'] as string | undefined) ?? msg.event;

      switch (eventType) {
        case 'step.delta': {
          const index = Number(data['index'] ?? 0);
          const delta = (data['delta'] ?? {}) as { type?: string; text?: string; id?: string; name?: string; arguments?: unknown };
          if (delta.type === 'text' && delta.text) {
            yield { type: 'text_delta', text: delta.text };
          } else if (delta.type === 'function_call') {
            let call = openCalls.get(index);
            if (!call && delta.id && delta.name) {
              call = { id: delta.id, name: delta.name, json: '', done: false };
              openCalls.set(index, call);
              yield { type: 'tool_call_start', id: call.id, name: call.name };
            }
            if (!call) break;
            if (typeof delta.arguments === 'string' && delta.arguments !== '') {
              call.json += delta.arguments;
              yield { type: 'tool_call_delta', id: call.id, partialJson: delta.arguments };
            } else if (delta.arguments && typeof delta.arguments === 'object') {
              call.json = JSON.stringify(delta.arguments);
              const end = finishCall(index);
              if (end) yield end;
            }
          }
          // thought_summary, thought_signature and unknown delta types are ignored.
          break;
        }
        case 'interaction.completed':
          completed = data['interaction'] as WireInteraction;
          break;
        case 'error': {
          const e = (data['error'] ?? {}) as WireErrorBody;
          throw this.#classified(e, {});
        }
        default:
          break; // interaction.created, interaction.status_update, unknown future events
      }
    }

    for (const index of [...openCalls.keys()]) {
      const end = finishCall(index);
      if (end) yield end;
    }

    if (!completed) {
      throw new ProviderError('Gemini stream ended without interaction.completed', 'network_failure', { providerId: this.providerId });
    }
    yield { type: 'done', response: this.#toResponse(completed, request.modelId) };
  }

  classifyError(error: unknown): ProviderErrorClass {
    if (error instanceof ProviderError) return error.classification;
    return this.#wrapUnknown(error).classification;
  }

  // ---------- Request building ----------

  #buildBody(request: GenerateRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: request.modelId,
      input: toSteps(request.messages),
      store: false,
    };
    if (request.system) body['system_instruction'] = request.system;
    if (request.tools && request.tools.length > 0) {
      body['tools'] = request.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.inputSchema }));
    }
    const gen: Record<string, unknown> = {};
    if (request.maxOutputTokens !== undefined) gen['max_output_tokens'] = request.maxOutputTokens;
    if (request.temperature !== undefined) gen['temperature'] = request.temperature;
    if (request.effort) gen['thinking_level'] = request.effort === 'max' ? 'high' : request.effort;
    if (Object.keys(gen).length > 0) body['generation_config'] = gen;
    if (request.outputSchema) body['response_format'] = { type: 'text', mime_type: 'application/json', schema: request.outputSchema };
    return body;
  }

  // ---------- Response mapping ----------

  #toResponse(i: WireInteraction, fallbackModel: string): GenerateResponse {
    if (i.status === 'failed' || i.error) {
      throw this.#classified(i.error ?? { code: 'api_error', message: 'Interaction failed' }, {});
    }
    const textParts: string[] = [];
    const toolCalls: ToolCall[] = [];
    for (const step of i.outputs ?? []) {
      if (step.type === 'model_output') {
        for (const c of step.content ?? []) if (c.type === 'text' && c.text) textParts.push(c.text);
      } else if (step.type === 'function_call' && step.id && step.name) {
        toolCalls.push({ id: step.id, name: step.name, input: step.arguments ?? {} });
      }
    }
    let stopReason: StopReason = 'other';
    if (i.status === 'completed') stopReason = toolCalls.length > 0 ? 'tool_use' : 'end_turn';
    const res: GenerateResponse = {
      text: textParts.join(''),
      toolCalls,
      stopReason,
      usage: toUsage(i.usage ?? {}),
      modelId: i.model ?? fallbackModel,
    };
    if (i.id) res.requestId = i.id;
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
      'x-goog-api-key': this.#apiKey,
      'content-type': 'application/json',
      accept: streaming ? 'text/event-stream' : 'application/json',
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
      let parsed: { error?: WireErrorBody } | undefined;
      try { parsed = (await response.json()) as { error?: WireErrorBody }; } catch { /* non-JSON error body */ }
      const retry = response.headers.get('retry-after');
      const details: { status: number; retryAfterSeconds?: number } = { status: response.status };
      if (retry && !Number.isNaN(Number(retry))) details.retryAfterSeconds = Number(retry);
      throw this.#classified(parsed?.error ?? { message: response.statusText }, details);
    }

    if (streaming) return { body: undefined, response };
    return { body: await response.json(), response };
  }

  #classified(e: WireErrorBody, details: { status?: number; retryAfterSeconds?: number }): ProviderError {
    const code = typeof e.code === 'string' ? e.code : (e.status ?? (details.status !== undefined ? `http_${details.status}` : 'unknown'));
    const message = e.message ?? '';
    return new ProviderError(`Gemini ${code}: ${message}`, classify(code, message, details.status), {
      providerId: this.providerId,
      providerErrorType: code,
      ...details,
    });
  }

  #wrapUnknown(e: unknown): ProviderError {
    const name = e instanceof Error ? e.name : 'UnknownError';
    const msg = e instanceof Error ? e.message : String(e);
    const safe = msg.split(this.#apiKey).join('[redacted]');
    return new ProviderError(`Gemini request failed (${name}): ${safe}`, 'network_failure', { providerId: this.providerId });
  }
}

// ---------- Helpers ----------

/** Spec 5.10 stage 7. Accepts both snake_case codes and RPC STATUS strings. */
function classify(code: string, message: string, status?: number): ProviderErrorClass {
  switch (code.toLowerCase()) {
    case 'permission_denied':
    case 'failed_precondition':
    case 'unauthenticated':
      return 'authentication_failure';
    case 'payment_required':
    case 'quota_exceeded':
      return 'quota_exhausted';
    case 'rate_limit_exceeded':
    case 'too_many_requests':
      return 'rate_limited';
    case 'resource_exhausted':
      return /quota/i.test(message) ? 'quota_exhausted' : 'rate_limited';
    case 'not_found':
    case 'model_not_found':
      return 'model_unavailable';
    case 'api_error':
    case 'internal':
    case 'service_unavailable':
    case 'unavailable':
      return 'provider_internal_error';
    case 'deadline_exceeded':
    case 'gateway_timeout':
      return 'network_failure';
    case 'invalid_request':
    case 'invalid_argument':
      return 'policy_violation';
  }
  if (status === 401 || status === 403) return 'authentication_failure';
  if (status === 402) return 'quota_exhausted';
  if (status === 404) return 'model_unavailable';
  if (status === 429) return 'rate_limited';
  if (status === 504) return 'network_failure';
  if (status !== undefined && status >= 500) return 'provider_internal_error';
  return 'policy_violation';
}

function toUsage(u: WireUsage): Usage {
  return {
    inputTokens: u.total_input_tokens ?? 0,
    outputTokens: (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0),
    cacheWriteTokens: 0,
    cacheReadTokens: u.total_cached_tokens ?? 0,
  };
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return { _unparsed: s }; }
}

/** Stateless history: user_input, model_output, function_call and function_result steps. */
function toSteps(messages: ChatMessage[]): Record<string, unknown>[] {
  const steps: Record<string, unknown>[] = [];
  for (const m of messages) {
    const parts: ContentPart[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    let content: Record<string, unknown>[] = [];
    const flush = () => {
      if (content.length === 0) return;
      steps.push({ type: m.role === 'user' ? 'user_input' : 'model_output', content });
      content = [];
    };
    for (const p of parts) {
      switch (p.type) {
        case 'text':
          content.push({ type: 'text', text: p.text });
          break;
        case 'image':
          content.push({ type: 'image', data: p.data, mime_type: p.mediaType });
          break;
        case 'document':
          content.push({ type: 'document', data: p.data, mime_type: p.mediaType });
          break;
        case 'tool_call':
          flush();
          steps.push({ type: 'function_call', id: p.id, name: p.name, arguments: p.input });
          break;
        case 'tool_result': {
          flush();
          const step: Record<string, unknown> = { type: 'function_result', call_id: p.toolCallId, result: [{ type: 'text', text: p.content }] };
          const name = findCallName(steps, p.toolCallId);
          if (name) step['name'] = name;
          if (p.isError) step['is_error'] = true;
          steps.push(step);
          break;
        }
      }
    }
    flush();
  }
  return steps;
}

function findCallName(steps: Record<string, unknown>[], callId: string): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]!;
    if (s['type'] === 'function_call' && s['id'] === callId) return s['name'] as string;
  }
  return undefined;
}
