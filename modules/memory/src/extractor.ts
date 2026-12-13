/**
 * Memory extraction (spec Module 05). After a conversation turn, ask a model
 * for candidate memories worth keeping, then store the confident, well-formed
 * ones as inferred via MemoryService (which dedups). The model call is injected
 * as `generate` so the caller routes it through the provider router — extraction
 * therefore respects the active AI mode and budget automatically.
 *
 * Deterministic extraction (Module 17 note) stays the caller's job; this module
 * handles the model-driven candidates and never trusts them beyond `inferred`.
 */
import type { MemoryCategory, MemoryCategoryDef } from './importance.ts';
import type { MemoryService } from './memory-service.ts';

const CORE_EXTRACT_CATEGORIES: readonly MemoryCategory[] = [
  'personal_fact', 'preference', 'professional_context', 'project_context',
  'decision', 'task', 'note',
];

export interface ExtractGenerateRequest {
  prompt: string;
  outputSchema: Record<string, unknown>;
  userId: string;
  workspaceId: string;
}

/** Injected model call returning parsed structured output. */
export type ExtractGenerate = (req: ExtractGenerateRequest) => Promise<{ structured: unknown }>;

export interface ExtractTurnMessage {
  role: 'user' | 'assistant';
  content: string;
  messageId?: string;
}

export interface ExtractTurn {
  userId: string;
  workspaceId: string;
  conversationId?: string;
  messages: ExtractTurnMessage[];
  /** Trust of the turn's content (Module 17). Default 'user'. */
  trust?: 'user' | 'system' | 'untrusted';
}

export interface MemoryExtractorOptions {
  memory: MemoryService;
  generate: ExtractGenerate;
  /** Candidates below this confidence are discarded. Default 0.5. */
  minConfidence?: number;
  /** Cap on candidates stored per turn. Default 10. */
  maxPerTurn?: number;
  /** Categories a feature plug-in adds to what is extracted (and how the prompt names them). */
  extraCategories?: readonly MemoryCategoryDef[];
}

interface Candidate {
  category: MemoryCategory;
  subject?: string;
  content: string;
  confidence: number;
}

const schemaFor = (categories: readonly string[]) => ({
  type: 'object',
  additionalProperties: false,
  required: ['memories'],
  properties: {
    memories: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['category', 'content', 'confidence'],
        properties: {
          category: { type: 'string', enum: categories },
          subject: { type: 'string', description: 'A short stable key for facts that can change, e.g. "city", "employer". Omit for one-off notes.' },
          content: { type: 'string', description: 'The memory, as a concise standalone statement.' },
          confidence: { type: 'number', description: '0..1 how sure this is worth remembering.' },
        },
      },
    },
  },
} as const);

export class MemoryExtractor {
  readonly #memory: MemoryService;
  readonly #generate: ExtractGenerate;
  readonly #minConfidence: number;
  readonly #maxPerTurn: number;
  readonly #categories: readonly string[];
  readonly #schema: Record<string, unknown>;
  readonly #kept: string;

  constructor(options: MemoryExtractorOptions) {
    this.#memory = options.memory;
    this.#generate = options.generate;
    this.#minConfidence = options.minConfidence ?? 0.5;
    this.#maxPerTurn = options.maxPerTurn ?? 10;
    const extra = options.extraCategories ?? [];
    this.#categories = [...CORE_EXTRACT_CATEGORIES, ...extra.map((c) => c.id)];
    this.#schema = schemaFor(this.#categories) as unknown as Record<string, unknown>;
    this.#kept = ['preferences', 'personal and professional facts', 'decisions', 'tasks', ...extra.flatMap((c) => (c.hint ? [c.hint] : []))].join(', ');
  }

  async extract(turn: ExtractTurn): Promise<string[]> {
    const userText = turn.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n').trim();
    if (userText === '') return [];

    const transcript = turn.messages.map((m) => `${m.role}: ${m.content}`).join('\n');
    const prompt =
      'Extract durable facts worth remembering about the user from this conversation turn. ' +
      'Only include things that will still matter later (' + this.#kept + '). ' +
      'Do not include pleasantries, the assistant\'s own statements, or transient details.\n\n' +
      transcript;

    let structured: unknown;
    try {
      ({ structured } = await this.#generate({ prompt, outputSchema: this.#schema, userId: turn.userId, workspaceId: turn.workspaceId }));
    } catch {
      return [];
    }

    const candidates = this.#parse(structured);
    const lastUserMessageId = [...turn.messages].reverse().find((m) => m.role === 'user')?.messageId;

    const ids: string[] = [];
    for (const c of candidates.slice(0, this.#maxPerTurn)) {
      const id = await this.#memory.remember({
        userId: turn.userId,
        workspaceId: turn.workspaceId,
        category: c.category,
        content: c.content,
        ...(c.subject ? { subject: c.subject } : {}),
        provenance: 'inferred',
        confidence: c.confidence,
        source: {
          sourceType: 'message',
          ...(turn.conversationId ? { conversationId: turn.conversationId } : {}),
          ...(lastUserMessageId ? { messageId: lastUserMessageId } : {}),
          trust: turn.trust ?? 'user',
        },
      });
      ids.push(id);
    }
    return ids;
  }

  #parse(structured: unknown): Candidate[] {
    const list = (structured as { memories?: unknown })?.memories;
    if (!Array.isArray(list)) return [];
    const out: Candidate[] = [];
    for (const raw of list) {
      const c = raw as Partial<Candidate>;
      if (typeof c.content !== 'string' || c.content.trim() === '') continue;
      if (typeof c.category !== 'string' || !this.#categories.includes(c.category)) continue;
      const confidence = typeof c.confidence === 'number' ? c.confidence : 0;
      if (confidence < this.#minConfidence) continue;
      out.push({
        category: c.category as MemoryCategory,
        content: c.content.trim(),
        confidence,
        ...(typeof c.subject === 'string' && c.subject.trim() !== '' ? { subject: c.subject.trim() } : {}),
      });
    }
    return out;
  }
}
