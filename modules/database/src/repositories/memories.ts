/**
 * Postgres implementation of the memory repository (spec Module 05). Hybrid
 * retrieval: `vectorSearch` uses the pgvector HNSW cosine index, `textSearch`
 * uses the tsvector GIN index; MemoryService fuses the two id lists with RRF.
 * All queries are workspace- and (via RLS) user-scoped.
 */
import type { MemoryRepo, MemoryRow, MemorySourceRow, NewMemoryRow } from '@jarvis/memory';
import type { Queryable } from '../queryable.ts';

interface Row {
  id: string;
  user_id: string;
  workspace_id: string;
  category: MemoryRow['category'];
  provenance: MemoryRow['provenance'];
  content: string;
  subject: string | null;
  importance: number;
  recurrence: number;
  pinned: boolean;
  confidence: number;
  embedding: string | null;
  embedding_model: string | null;
  superseded_by: string | null;
  expires_at: Date | null;
  last_accessed_at: Date;
  created_at: Date;
}

/** pgvector accepts a bracketed, comma-separated string literal: '[0.1,0.2,...]'. */
function toVectorLiteral(v: readonly number[]): string {
  return `[${v.join(',')}]`;
}
function fromVectorLiteral(s: string | null): number[] {
  if (!s) return [];
  return s.replace(/^\[|\]$/g, '').split(',').filter(Boolean).map(Number);
}
function mapRow(r: Row): MemoryRow {
  return {
    id: r.id, userId: r.user_id, workspaceId: r.workspace_id, category: r.category, provenance: r.provenance,
    content: r.content, subject: r.subject, importance: r.importance, recurrence: r.recurrence, pinned: r.pinned,
    confidence: r.confidence, embedding: fromVectorLiteral(r.embedding), embeddingModel: r.embedding_model,
    supersededBy: r.superseded_by, expiresAt: r.expires_at ? r.expires_at.getTime() : null,
    lastAccessedAt: r.last_accessed_at.getTime(), createdAt: r.created_at.getTime(),
  };
}
const COLS = 'id, user_id, workspace_id, category, provenance, content, subject, importance, recurrence, pinned, confidence, embedding::text AS embedding, embedding_model, superseded_by, expires_at, last_accessed_at, created_at';

export class MemoryRepository {
  readonly #q: Queryable;
  constructor(q: Queryable) {
    this.#q = q;
  }

  async insert(row: NewMemoryRow): Promise<string> {
    const r = await this.#q.query<{ id: string }>(
      `INSERT INTO memories (user_id, workspace_id, category, provenance, content, subject, importance, pinned, confidence, embedding, embedding_model, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::vector,$11,$12) RETURNING id`,
      [row.userId, row.workspaceId, row.category, row.provenance, row.content, row.subject, row.importance, row.pinned, row.confidence,
        toVectorLiteral(row.embedding), row.embeddingModel, row.expiresAt === null ? null : new Date(row.expiresAt)],
    );
    return r.rows[0]!.id;
  }

  async addSource(s: MemorySourceRow): Promise<void> {
    await this.#q.query(
      `INSERT INTO memory_sources (user_id, memory_id, source_type, source_id, conversation_id, message_id, trust, excerpt)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [s.userId, s.memoryId, s.sourceType, s.sourceId ?? null, s.conversationId ?? null, s.messageId ?? null, s.trust, s.excerpt ?? null],
    );
  }

  async getById(_userId: string, id: string): Promise<MemoryRow | undefined> {
    const r = await this.#q.query<Row>(`SELECT ${COLS} FROM memories WHERE id = $1`, [id]);
    return r.rows[0] ? mapRow(r.rows[0]) : undefined;
  }

  async findActiveBySubject(_userId: string, workspaceId: string, category: string, subject: string): Promise<MemoryRow | undefined> {
    const r = await this.#q.query<Row>(
      `SELECT ${COLS} FROM memories WHERE workspace_id = $1 AND category = $2 AND subject = $3 AND superseded_by IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [workspaceId, category, subject],
    );
    return r.rows[0] ? mapRow(r.rows[0]) : undefined;
  }

  async vectorSearch(_userId: string, workspaceId: string, embedding: number[], limit: number): Promise<string[]> {
    const r = await this.#q.query<{ id: string }>(
      `SELECT id FROM memories
       WHERE workspace_id = $1 AND superseded_by IS NULL AND embedding IS NOT NULL
         AND (expires_at IS NULL OR expires_at > now())
       ORDER BY embedding <=> $2::vector
       LIMIT $3`,
      [workspaceId, toVectorLiteral(embedding), limit],
    );
    return r.rows.map((x) => x.id);
  }

  async textSearch(_userId: string, workspaceId: string, query: string, limit: number): Promise<string[]> {
    const r = await this.#q.query<{ id: string }>(
      `SELECT id FROM memories
       WHERE workspace_id = $1 AND superseded_by IS NULL
         AND (expires_at IS NULL OR expires_at > now())
         AND fts @@ websearch_to_tsquery('english', $2)
       ORDER BY ts_rank(fts, websearch_to_tsquery('english', $2)) DESC
       LIMIT $3`,
      [workspaceId, query, limit],
    );
    return r.rows.map((x) => x.id);
  }

  async loadMany(_userId: string, ids: readonly string[]): Promise<MemoryRow[]> {
    if (ids.length === 0) return [];
    const r = await this.#q.query<Row>(`SELECT ${COLS} FROM memories WHERE id = ANY($1) AND superseded_by IS NULL`, [ids]);
    return r.rows.map(mapRow);
  }

  async bumpRecurrence(_userId: string, id: string, importance: number): Promise<void> {
    await this.#q.query('UPDATE memories SET recurrence = recurrence + 1, importance = $2, last_accessed_at = now() WHERE id = $1', [id, importance]);
  }

  async supersede(_userId: string, oldId: string, newId: string): Promise<void> {
    await this.#q.query('UPDATE memories SET superseded_by = $2 WHERE id = $1', [oldId, newId]);
  }

  async touchAccessed(_userId: string, ids: readonly string[], at: number): Promise<void> {
    if (ids.length === 0) return;
    await this.#q.query('UPDATE memories SET last_accessed_at = $2 WHERE id = ANY($1)', [ids, new Date(at)]);
  }

  async delete(_userId: string, id: string): Promise<void> {
    await this.#q.query('DELETE FROM memories WHERE id = $1', [id]);
  }

  async deleteExpired(_userId: string, now: number): Promise<number> {
    const r = await this.#q.query('DELETE FROM memories WHERE expires_at IS NOT NULL AND expires_at <= $1', [new Date(now)]);
    return r.rowCount ?? 0;
  }
}

/** Compile-time assurance the Postgres class satisfies the port. */
export const _memoryRepoConforms: new (q: Queryable) => MemoryRepo = MemoryRepository;
