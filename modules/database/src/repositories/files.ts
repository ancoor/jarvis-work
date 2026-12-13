/**
 * Postgres implementation of the file repository (spec Module 16). Chunk search
 * mirrors memory: pgvector HNSW for vectors, tsvector GIN for text; FileService
 * fuses the id lists with RRF. Workspace- and (via RLS) user-scoped.
 */
import type { FileChunkRow, FileRecord, FileRepo, NewFileChunk, NewFileRecord } from '@jarvis/files';
import type { Queryable } from '../queryable.ts';

function toVectorLiteral(v: readonly number[]): string {
  return `[${v.join(',')}]`;
}
function fromVectorLiteral(s: string | null): number[] {
  if (!s) return [];
  return s.replace(/^\[|\]$/g, '').split(',').filter(Boolean).map(Number);
}

interface FileRow {
  id: string; user_id: string; workspace_id: string; filename: string; media_type: string;
  blob_hash: string; byte_size: string; page_count: number | null; title: string | null; created_at: Date;
}
function mapFile(r: FileRow): FileRecord {
  return {
    id: r.id, userId: r.user_id, workspaceId: r.workspace_id, filename: r.filename, mediaType: r.media_type,
    blobHash: r.blob_hash, byteSize: Number(r.byte_size), pageCount: r.page_count, title: r.title, createdAt: r.created_at.getTime(),
  };
}

interface ChunkRow {
  id: string; file_id: string; user_id: string; workspace_id: string; idx: number;
  content: string; char_start: number; tokens: number; embedding: string | null; embedding_model: string | null;
}

export class FileRepository {
  readonly #q: Queryable;
  constructor(q: Queryable) {
    this.#q = q;
  }

  async insertFile(row: NewFileRecord): Promise<string> {
    const r = await this.#q.query<{ id: string }>(
      `INSERT INTO files (user_id, workspace_id, filename, media_type, blob_hash, byte_size, page_count, title)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [row.userId, row.workspaceId, row.filename, row.mediaType, row.blobHash, row.byteSize, row.pageCount, row.title],
    );
    return r.rows[0]!.id;
  }

  async insertChunks(chunks: readonly NewFileChunk[]): Promise<void> {
    for (const c of chunks) {
      await this.#q.query(
        `INSERT INTO file_chunks (user_id, workspace_id, file_id, idx, content, char_start, tokens, embedding, embedding_model)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::vector,$9)`,
        [c.userId, c.workspaceId, c.fileId, c.index, c.content, c.charStart, c.tokens, toVectorLiteral(c.embedding), c.embeddingModel],
      );
    }
  }

  async getFile(_userId: string, fileId: string): Promise<FileRecord | undefined> {
    const r = await this.#q.query<FileRow>('SELECT * FROM files WHERE id = $1', [fileId]);
    return r.rows[0] ? mapFile(r.rows[0]) : undefined;
  }

  async listFiles(_userId: string, workspaceId: string): Promise<FileRecord[]> {
    const r = await this.#q.query<FileRow>('SELECT * FROM files WHERE workspace_id = $1 ORDER BY created_at DESC', [workspaceId]);
    return r.rows.map(mapFile);
  }

  async vectorSearch(_userId: string, workspaceId: string, embedding: number[], limit: number): Promise<string[]> {
    const r = await this.#q.query<{ id: string }>(
      `SELECT id FROM file_chunks WHERE workspace_id = $1 AND embedding IS NOT NULL
       ORDER BY embedding <=> $2::vector LIMIT $3`,
      [workspaceId, toVectorLiteral(embedding), limit],
    );
    return r.rows.map((x) => x.id);
  }

  async textSearch(_userId: string, workspaceId: string, query: string, limit: number): Promise<string[]> {
    const r = await this.#q.query<{ id: string }>(
      `SELECT id FROM file_chunks
       WHERE workspace_id = $1 AND fts @@ websearch_to_tsquery('english', $2)
       ORDER BY ts_rank(fts, websearch_to_tsquery('english', $2)) DESC LIMIT $3`,
      [workspaceId, query, limit],
    );
    return r.rows.map((x) => x.id);
  }

  async loadChunks(_userId: string, chunkIds: readonly string[]): Promise<FileChunkRow[]> {
    if (chunkIds.length === 0) return [];
    const r = await this.#q.query<ChunkRow>('SELECT id, file_id, user_id, workspace_id, idx, content, char_start, tokens, embedding::text AS embedding, embedding_model FROM file_chunks WHERE id = ANY($1)', [chunkIds]);
    return r.rows.map((c) => ({
      id: c.id, fileId: c.file_id, userId: c.user_id, workspaceId: c.workspace_id, index: c.idx,
      content: c.content, charStart: c.char_start, tokens: c.tokens, embedding: fromVectorLiteral(c.embedding), embeddingModel: c.embedding_model ?? '',
    }));
  }

  async deleteFile(_userId: string, fileId: string): Promise<void> {
    await this.#q.query('DELETE FROM files WHERE id = $1', [fileId]); // file_chunks cascade
  }
}

/** Compile-time assurance the Postgres class satisfies the port. */
export const _fileRepoConforms: new (q: Queryable) => FileRepo = FileRepository;
