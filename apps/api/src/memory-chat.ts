/**
 * Chat-facing memory wiring (spec Module 05/19). Wraps MemoryService for recall
 * and MemoryExtractor for capture, implementing the ChatMemory port the chat
 * route uses. Extraction routes its model call through the provider router, so
 * it respects the active mode and budget. Construction is the caller's job
 * (main.ts), guarded by local-embedder availability.
 */
import type { MemoryExtractor, MemoryService } from '@jarvis/memory';
import type { ChatMemory, RecalledMemory } from './services.ts';

export interface MemoryChatDeps {
  memory: MemoryService;
  extractor: MemoryExtractor;
  /** True when the turn's content should be treated as untrusted (Module 17). */
  trustFor?: (conversationId: string) => 'user' | 'untrusted';
}

export class MemoryChat implements ChatMemory {
  readonly #memory: MemoryService;
  readonly #extractor: MemoryExtractor;
  readonly #trustFor: (conversationId: string) => 'user' | 'untrusted';
  readonly #pending = new Set<Promise<unknown>>();

  constructor(deps: MemoryChatDeps) {
    this.#memory = deps.memory;
    this.#extractor = deps.extractor;
    this.#trustFor = deps.trustFor ?? (() => 'user');
  }

  /** Resolves when all captures started so far have finished. For tests and graceful shutdown. */
  async whenIdle(): Promise<void> {
    await Promise.allSettled([...this.#pending]);
  }

  async recall(userId: string, workspaceId: string, query: string, limit = 6): Promise<RecalledMemory[]> {
    const results = await this.#memory.search({ userId, workspaceId, query, limit });
    return results.map((r) => ({ id: r.id, text: r.content, score: r.score }));
  }

  async capture(input: { userId: string; workspaceId: string; conversationId: string; userText: string; assistantText: string; userMessageId?: string }): Promise<void> {
    const p = this.#doCapture(input);
    this.#pending.add(p);
    try { await p; } finally { this.#pending.delete(p); }
  }

  async #doCapture(input: { userId: string; workspaceId: string; conversationId: string; userText: string; assistantText: string; userMessageId?: string }): Promise<void> {
    await this.#extractor.extract({
      userId: input.userId,
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      trust: this.#trustFor(input.conversationId),
      messages: [
        { role: 'user', content: input.userText, ...(input.userMessageId ? { messageId: input.userMessageId } : {}) },
        { role: 'assistant', content: input.assistantText },
      ],
    });
  }
}
