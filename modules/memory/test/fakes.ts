import type { Embedder, Embedding } from '../src/embedder.ts';
import type { MemoryRepo, MemoryRow, MemorySourceRow, NewMemoryRow } from '../src/memory-repo.ts';

/**
 * Toy embedder: a tiny bag-of-words vector over a fixed vocabulary, L2-normalized.
 * Enough for the service tests to exercise vector similarity deterministically.
 */
const VOCAB = ['pune', 'mumbai', 'india', 'live', 'lives', 'user', 'tea', 'coffee', 'prefers', 'software', 'engineer', 'note', 'pinned', 'temporary', 'admin', 'acme', 'globex', 'postgres', 'database', 'projects', 'use', 'uses', 'which', 'dark', 'mode', 'where', 'does'];

export function toyEmbedder(): Embedder {
  const model = 'toy';
  const vectorize = (text: string): Embedding => {
    const words = text.toLowerCase().split(/\W+/).filter(Boolean);
    const v: number[] = VOCAB.map((term) => (words.includes(term) ? 1 : 0));
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    const vector = v.map((x) => x / norm);
    return { vector, model, dimension: vector.length };
  };
  return {
    model,
    async embed(text) { return vectorize(text); },
    async embedBatch(texts) { return texts.map(vectorize); },
  };
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += (a[i] ?? 0) * (b[i] ?? 0);
  return dot; // inputs are unit vectors
}

export class FakeMemoryRepo implements MemoryRepo {
  rows = new Map<string, MemoryRow>();
  sources: MemorySourceRow[] = [];
  touched: string[] = [];
  #seq = 0;

  activeRows(): MemoryRow[] {
    return [...this.rows.values()].filter((r) => r.supersededBy === null);
  }

  async insert(row: NewMemoryRow): Promise<string> {
    const id = `mem-${++this.#seq}`;
    const now = Date.parse('2026-11-18T00:00:00Z');
    this.rows.set(id, {
      id, ...row, subject: row.subject, recurrence: 1, supersededBy: null,
      lastAccessedAt: now, createdAt: now,
    });
    return id;
  }
  async addSource(source: MemorySourceRow): Promise<void> { this.sources.push(source); }
  async getById(userId: string, id: string): Promise<MemoryRow | undefined> {
    const r = this.rows.get(id);
    return r && r.userId === userId ? r : undefined;
  }
  async findActiveBySubject(userId: string, workspaceId: string, category: string, subject: string): Promise<MemoryRow | undefined> {
    return this.activeRows().find((r) => r.userId === userId && r.workspaceId === workspaceId && r.category === category && r.subject === subject);
  }
  #active(userId: string, workspaceId: string, now = Date.parse('2026-11-18T00:00:00Z')): MemoryRow[] {
    return this.activeRows().filter((r) => r.userId === userId && r.workspaceId === workspaceId && (r.expiresAt === null || r.expiresAt > now));
  }
  async vectorSearch(userId: string, workspaceId: string, embedding: number[], limit: number): Promise<string[]> {
    return this.#active(userId, workspaceId)
      .map((r) => ({ id: r.id, sim: cosine(r.embedding, embedding) }))
      .filter((x) => x.sim > 0)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, limit)
      .map((x) => x.id);
  }
  async textSearch(userId: string, workspaceId: string, query: string, limit: number): Promise<string[]> {
    const terms = query.toLowerCase().split(/\W+/).filter((t) => t.length > 2);
    return this.#active(userId, workspaceId)
      .map((r) => ({ id: r.id, hits: terms.filter((t) => new RegExp(`\\b${t}`).test(r.content.toLowerCase())).length }))
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, limit)
      .map((x) => x.id);
  }
  async loadMany(userId: string, ids: readonly string[]): Promise<MemoryRow[]> {
    return ids.map((id) => this.rows.get(id)).filter((r): r is MemoryRow => !!r && r.userId === userId && r.supersededBy === null);
  }
  async bumpRecurrence(userId: string, id: string, importance: number): Promise<void> {
    const r = this.rows.get(id);
    if (r && r.userId === userId) { r.recurrence += 1; r.importance = importance; }
  }
  async supersede(userId: string, oldId: string, newId: string): Promise<void> {
    const r = this.rows.get(oldId);
    if (r && r.userId === userId) r.supersededBy = newId;
  }
  async touchAccessed(userId: string, ids: readonly string[], at: number): Promise<void> {
    for (const id of ids) { const r = this.rows.get(id); if (r && r.userId === userId) { r.lastAccessedAt = at; this.touched.push(id); } }
  }
  async delete(userId: string, id: string): Promise<void> {
    const r = this.rows.get(id);
    if (r && r.userId === userId) this.rows.delete(id);
  }
  async deleteExpired(userId: string, now: number): Promise<number> {
    let n = 0;
    for (const [id, r] of this.rows) if (r.userId === userId && r.expiresAt !== null && r.expiresAt <= now) { this.rows.delete(id); n++; }
    return n;
  }
}
