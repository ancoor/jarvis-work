/**
 * MemoryService (spec Module 05): store with dedup, hybrid retrieval, correct,
 * forget, expire. Embeddings are local; retrieval fuses a vector list and a
 * full-text list with RRF, then re-ranks by decayed importance so results are
 * both relevant and worth keeping. Memories derived from untrusted content stay
 * inferred (Module 17).
 */
import type { Embedder } from './embedder.ts';
import { reciprocalRankFusion } from './fusion.ts';
import { effectiveImportance, importanceScore, type MemoryCategory, type Provenance } from './importance.ts';
import type { MemoryRepo, MemoryRow, MemorySourceRow } from './memory-repo.ts';

export interface MemorySourceInput {
  sourceType: string;
  sourceId?: string;
  conversationId?: string;
  messageId?: string;
  trust?: 'user' | 'system' | 'untrusted';
  excerpt?: string;
}

export interface RememberInput {
  userId: string;
  workspaceId: string;
  category: MemoryCategory;
  content: string;
  subject?: string;
  provenance?: Provenance;
  pinned?: boolean;
  confidence?: number;
  difficulty?: number;
  expiresInMs?: number;
  source?: MemorySourceInput;
}

export interface SearchInput {
  userId: string;
  workspaceId: string;
  query: string;
  limit?: number;
  /** How many candidates to pull from each retrieval arm before fusion. */
  candidates?: number;
  weights?: { vector?: number; text?: number };
}

export interface SearchResult {
  id: string;
  workspaceId: string;
  category: MemoryCategory;
  content: string;
  provenance: Provenance;
  importance: number;
  /** Final rank score (fusion × decayed importance). */
  score: number;
}

export interface MemoryServiceOptions {
  repo: MemoryRepo;
  embedder: Embedder;
  now?: () => number;
  /** Weight of decayed importance when re-ranking fused results. Default 0.5. */
  importanceWeight?: number;
  /** Salience weights for categories a feature plug-in adds. */
  categoryWeights?: Readonly<Record<string, number>>;
}

export class MemoryService {
  readonly #repo: MemoryRepo;
  readonly #embedder: Embedder;
  readonly #now: () => number;
  readonly #importanceWeight: number;
  readonly #categoryWeights: Readonly<Record<string, number>> | undefined;

  constructor(options: MemoryServiceOptions) {
    this.#repo = options.repo;
    this.#embedder = options.embedder;
    this.#now = options.now ?? (() => Date.now());
    this.#importanceWeight = options.importanceWeight ?? 0.5;
    this.#categoryWeights = options.categoryWeights;
  }

  async remember(input: RememberInput): Promise<string> {
    const untrusted = input.source?.trust === 'untrusted';
    // Module 17: never promote untrusted content to confirmed.
    const provenance: Provenance = untrusted ? 'inferred' : (input.provenance ?? 'inferred');
    const subject = input.subject ?? null;

    // Dedup / correction by (category, subject).
    if (subject !== null) {
      const existing = await this.#repo.findActiveBySubject(input.userId, input.workspaceId, input.category, subject);
      if (existing) {
        if (normalize(existing.content) === normalize(input.content)) {
          const importance = this.#score({ ...input, provenance, recurrence: existing.recurrence + 1 });
          await this.#repo.bumpRecurrence(input.userId, existing.id, importance);
          return existing.id;
        }
        // Changed value → supersede as a correction.
        const newId = await this.#insert({ ...input, provenance, subject });
        await this.#repo.supersede(input.userId, existing.id, newId);
        return newId;
      }
    }
    return this.#insert({ ...input, provenance, subject });
  }

  async search(input: SearchInput): Promise<SearchResult[]> {
    const limit = input.limit ?? 8;
    const candidates = input.candidates ?? Math.max(20, limit * 3);
    const q = await this.#embedder.embed(input.query);

    const [vectorIds, textIds] = await Promise.all([
      this.#repo.vectorSearch(input.userId, input.workspaceId, q.vector, candidates),
      this.#repo.textSearch(input.userId, input.workspaceId, input.query, candidates),
    ]);

    const fused = reciprocalRankFusion(
      [
        { source: 'vector', ids: vectorIds },
        { source: 'text', ids: textIds },
      ],
      { weights: { vector: input.weights?.vector ?? 1, text: input.weights?.text ?? 1 } },
    );
    if (fused.length === 0) return [];

    const rows = await this.#repo.loadMany(input.userId, fused.map((f) => f.id));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const now = this.#now();

    const maxFusion = fused[0]!.score || 1;
    const ranked = fused
      .map((f) => {
        const row = byId.get(f.id);
        if (!row) return undefined;
        const decayed = effectiveImportance(row.importance, {
          createdAtMs: row.createdAt,
          lastAccessedMs: row.lastAccessedAt,
          now,
          noDecay: row.pinned || row.provenance === 'confirmed',
        });
        const score = (1 - this.#importanceWeight) * (f.score / maxFusion) + this.#importanceWeight * decayed;
        return { row, score };
      })
      .filter((x): x is { row: MemoryRow; score: number } => x !== undefined)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    if (ranked.length > 0) await this.#repo.touchAccessed(input.userId, ranked.map((r) => r.row.id), now);

    return ranked.map(({ row, score }) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      category: row.category,
      content: row.content,
      provenance: row.provenance,
      importance: row.importance,
      score,
    }));
  }

  async correct(userId: string, memoryId: string, newContent: string): Promise<string> {
    const old = await this.#repo.getById(userId, memoryId);
    if (!old) throw new Error(`memory ${memoryId} not found`);
    const newId = await this.#insert({
      userId,
      workspaceId: old.workspaceId,
      category: old.category === 'correction' ? old.category : old.category,
      content: newContent,
      ...(old.subject !== null ? { subject: old.subject } : {}),
      provenance: 'confirmed',
      pinned: old.pinned,
      isCorrection: true,
    });
    await this.#repo.supersede(userId, memoryId, newId);
    return newId;
  }

  async forget(userId: string, memoryId: string): Promise<void> {
    await this.#repo.delete(userId, memoryId);
  }

  async expire(userId: string): Promise<number> {
    return this.#repo.deleteExpired(userId, this.#now());
  }

  // ---------- internals ----------

  async #insert(input: Omit<RememberInput, 'subject'> & { provenance: Provenance; subject?: string | null; isCorrection?: boolean }): Promise<string> {
    const emb = await this.#embedder.embed(input.content);
    const importance = this.#score({ ...input, recurrence: 1 });
    const id = await this.#repo.insert({
      userId: input.userId,
      workspaceId: input.workspaceId,
      category: input.category,
      provenance: input.provenance,
      content: input.content,
      subject: input.subject ?? null,
      importance,
      pinned: input.pinned ?? false,
      confidence: input.confidence ?? (input.provenance === 'confirmed' ? 0.95 : 0.6),
      embedding: emb.vector,
      embeddingModel: emb.model,
      expiresAt: input.expiresInMs !== undefined ? this.#now() + input.expiresInMs : null,
    });
    if (input.source) {
      const src: MemorySourceRow = {
        memoryId: id,
        userId: input.userId,
        sourceType: input.source.sourceType,
        trust: input.source.trust ?? 'user',
      };
      if (input.source.sourceId) src.sourceId = input.source.sourceId;
      if (input.source.conversationId) src.conversationId = input.source.conversationId;
      if (input.source.messageId) src.messageId = input.source.messageId;
      if (input.source.excerpt) src.excerpt = input.source.excerpt;
      await this.#repo.addSource(src);
    }
    return id;
  }

  #score(input: { category: MemoryCategory; provenance: Provenance; recurrence: number; pinned?: boolean; difficulty?: number; isCorrection?: boolean }): number {
    return importanceScore({
      category: input.category,
      provenance: input.provenance,
      recurrence: input.recurrence,
      isCorrection: input.isCorrection ?? input.category === 'correction',
      linkedToMistake: input.isCorrection ?? false,
      difficulty: input.difficulty ?? 0,
      pinned: input.pinned ?? false,
    }, this.#categoryWeights);
  }
}

function normalize(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}
