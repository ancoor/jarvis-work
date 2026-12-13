import { createHash } from 'node:crypto';
import type { BlobStore, FileChunkRow, FileRecord, FileRepo, NewFileChunk, NewFileRecord, ParsedDocument, Parser } from '../src/ports.ts';

export class FakeBlobStore implements BlobStore {
  #blobs = new Map<string, Uint8Array>();
  async put(bytes: Uint8Array): Promise<string> {
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (!this.#blobs.has(hash)) this.#blobs.set(hash, bytes);
    return hash;
  }
  async get(hash: string): Promise<Uint8Array | undefined> {
    return this.#blobs.get(hash);
  }
  size(): number {
    return this.#blobs.size;
  }
}

export function fakeParser(byFilename: Record<string, string>, meta?: { pageCount?: number; title?: string }): Parser {
  return {
    async parse(input): Promise<ParsedDocument> {
      const text = byFilename[input.filename] ?? 'default text';
      const doc: ParsedDocument = { text };
      if (meta?.pageCount !== undefined) doc.pageCount = meta.pageCount;
      if (meta?.title !== undefined) doc.title = meta.title;
      return doc;
    },
  };
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += (a[i] ?? 0) * (b[i] ?? 0);
  return dot;
}

export class FakeFileRepo implements FileRepo {
  files = new Map<string, FileRecord>();
  chunks = new Map<string, FileChunkRow>();
  #seq = 0;

  chunksFor(fileId: string): FileChunkRow[] {
    return [...this.chunks.values()].filter((c) => c.fileId === fileId).sort((a, b) => a.index - b.index);
  }
  chunkCount(): number {
    return this.chunks.size;
  }

  async insertFile(row: NewFileRecord): Promise<string> {
    const id = `file-${++this.#seq}`;
    this.files.set(id, { id, ...row, createdAt: Date.parse('2026-11-18T00:00:00Z') });
    return id;
  }
  async insertChunks(rows: readonly NewFileChunk[]): Promise<void> {
    for (const r of rows) {
      const id = `chunk-${++this.#seq}`;
      this.chunks.set(id, { id, ...r });
    }
  }
  async getFile(userId: string, fileId: string): Promise<FileRecord | undefined> {
    const f = this.files.get(fileId);
    return f && f.userId === userId ? f : undefined;
  }
  async listFiles(userId: string, workspaceId: string): Promise<FileRecord[]> {
    return [...this.files.values()].filter((f) => f.userId === userId && f.workspaceId === workspaceId);
  }
  #active(userId: string, workspaceId: string): FileChunkRow[] {
    return [...this.chunks.values()].filter((c) => c.userId === userId && c.workspaceId === workspaceId);
  }
  async vectorSearch(userId: string, workspaceId: string, embedding: number[], limit: number): Promise<string[]> {
    return this.#active(userId, workspaceId)
      .map((c) => ({ id: c.id, sim: cosine(c.embedding, embedding) }))
      .filter((x) => x.sim > 0)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, limit)
      .map((x) => x.id);
  }
  async textSearch(userId: string, workspaceId: string, query: string, limit: number): Promise<string[]> {
    const terms = query.toLowerCase().split(/\W+/).filter((t) => t.length > 2);
    return this.#active(userId, workspaceId)
      .map((c) => ({ id: c.id, hits: terms.filter((t) => new RegExp(`\\b${t}`).test(c.content.toLowerCase())).length }))
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, limit)
      .map((x) => x.id);
  }
  async loadChunks(userId: string, chunkIds: readonly string[]): Promise<FileChunkRow[]> {
    return chunkIds.map((id) => this.chunks.get(id)).filter((c): c is FileChunkRow => !!c && c.userId === userId);
  }
  async deleteFile(userId: string, fileId: string): Promise<void> {
    const f = this.files.get(fileId);
    if (!f || f.userId !== userId) return;
    this.files.delete(fileId);
    for (const [id, c] of this.chunks) if (c.fileId === fileId) this.chunks.delete(id);
  }
}
