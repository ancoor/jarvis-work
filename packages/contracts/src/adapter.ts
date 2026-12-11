/**
 * Provider adapter contract (spec 3.3, 5.4).
 * Every provider is reached only through this interface, so no module ever
 * depends on one provider's wire format.
 */
import type { Capability, ModelInfo, ProviderErrorClass } from './ai.ts';

// ---------- Request ----------

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'; data: string }
  | { type: 'document'; mediaType: 'application/pdf'; data: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolCallId: string; content: string; isError?: boolean };

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for the tool input. */
  inputSchema: Record<string, unknown>;
}

/** A JSON Schema the response must conform to. Objects must set additionalProperties: false. */
export type OutputSchema = Record<string, unknown>;

export interface GenerateRequest {
  modelId: string;
  system?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  /** When set, the response text is JSON conforming to this schema. */
  outputSchema?: OutputSchema;
  maxOutputTokens?: number;
  temperature?: number;
  /** Mark stable prefixes (system, tools) for provider prompt caching. Default true. */
  cacheStablePrefix?: boolean;
  /** Reasoning effort, mapped per provider. */
  effort?: 'low' | 'medium' | 'high' | 'max';
  signal?: AbortSignal;
}

// ---------- Response ----------

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** Tokens written to the provider's prompt cache this request (0 if unsupported). */
  cacheWriteTokens: number;
  /** Tokens served from the provider's prompt cache (0 if unsupported). */
  cacheReadTokens: number;
}

export type StopReason = 'end_turn' | 'max_tokens' | 'tool_use' | 'stop_sequence' | 'refusal' | 'other';

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface GenerateResponse {
  text: string;
  toolCalls: ToolCall[];
  stopReason: StopReason;
  usage: Usage;
  modelId: string;
  /** Provider request ID for support and audit. */
  requestId?: string;
}

export type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'tool_call_start'; id: string; name: string }
  | { type: 'tool_call_delta'; id: string; partialJson: string }
  | { type: 'tool_call_end'; toolCall: ToolCall }
  | { type: 'done'; response: GenerateResponse };

// ---------- Errors ----------

export interface ProviderErrorDetails {
  providerId: string;
  status?: number;
  providerErrorType?: string;
  requestId?: string;
  /** Seconds the provider asked us to wait, when known. */
  retryAfterSeconds?: number;
}

export class ProviderError extends Error {
  override readonly name = 'ProviderError';
  readonly classification: ProviderErrorClass;
  readonly details: ProviderErrorDetails;

  constructor(message: string, classification: ProviderErrorClass, details: ProviderErrorDetails) {
    super(message);
    this.classification = classification;
    this.details = details;
  }
}

// ---------- Adapter ----------

export interface ConnectionHealth {
  ok: boolean;
  checkedAt: string;
  latencyMs?: number;
  error?: ProviderErrorClass;
  message?: string;
}

export interface ProviderAdapter {
  readonly providerId: string;
  /** Which operations this adapter implements at all (model-independent). */
  readonly supportedCapabilities: readonly Capability[];

  validateConnection(): Promise<ConnectionHealth>;
  listModels(): Promise<ModelInfo[]>;
  generate(request: GenerateRequest): Promise<GenerateResponse>;
  stream(request: GenerateRequest): AsyncIterable<StreamEvent>;
  /** Count input tokens without generating. Optional per provider. */
  countTokens?(request: GenerateRequest): Promise<number>;
  classifyError(error: unknown): ProviderErrorClass;
}
