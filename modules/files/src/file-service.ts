/**
 * FileService (spec Module 16 → Module 05 retrieval). Ingest preserves the
 * original bytes (content-addressed), parses to text via the sidecar, chunks,
 * embeds each chunk locally, and stores file + chunk rows. Search runs a hybrid
 * vector + full-text query over chunks, fused with RRF, and returns passages
 * with their file reference. Parse failure aborts before any rows are written.
 */
import type { Embedder } from '@jarvis/memory';
import { reciprocalRankFusion } from '@jarvis/memory';
import { chunkText } from './chunker.ts';
import type { BlobStore, FileChunkRow, FileRepo, NewFileChunk, Parser } from './ports.ts';

export interface FileServiceOptions {
  repo: FileRepo;
  blobs: BlobStore;
  embedder: Embedder;
  parser: Parser;
  chunkMaxTokens?: number;
  chunkOverlapTokens?: number;
  now?: () => number;
}

export interface IngestInput {
  userId: string;
  workspaceId: string;
  filename: string;
  mediaType: string;
  bytes: Uint8Array;
}

export interface IngestResult {
  fileId: string;
  chunkCount: number;
}

export interface FileSearchInput {
  userId: string;
  workspaceId: string;
  query: string;
  limit?: number;
}

export interface FileSearchHit {
  chunkId: string;
  fileId: string;
  filename: string;
  workspaceId: string;
  text: string;
  score: number;
}

/** chars/4 token approximation, matching the chat route's budgeting. */
const approxTokens = (text: string): number => Math.ceil(text.length / 4);

export class FileService {
  readonly #repo: FileRepo;
  readonly #blobs: BlobStore;
  readonly #embedder: Embedder;
  readonly #parser: Parser;
  readonly #maxTokens: number;
  readonly #overlap: number;

  constructor(options: FileServiceOptions) {
    this.#repo = options.repo;
    this.#blobs = options.blobs;
    this.#embedder = options.embedder;
    this.#parser = options.parser;
    this.#maxTokens = options.chunkMaxTokens ?? 400;
    this.#overlap = options.chunkOverlapTokens ?? 40;
  }

  async ingest(input: IngestInput): Promise<IngestResult> {
    // Parse first: if it fails, nothing is stored.
    const parsed = await this.#parser.parse({ filename: input.filename, mediaType: input.mediaType, bytes: input.bytes });

    // Preserve the original (content-addressed; identical bytes dedupe).
    const blobHash = await this.#blobs.put(input.bytes);

    const fileId = await this.#repo.insertFile({
      userId: input.userId,
      workspaceId: input.workspaceId,
      filename: input.filename,
      mediaType: input.mediaType,
      blobHash,
      byteSize: input.bytes.byteLength,
      pageCount: parsed.pageCount ?? null,
      title: parsed.title ?? null,
    });

    const chunks = chunkText(parsed.text, { countTokens: approxTokens, maxTokens: this.#maxTokens, overlapTokens: this.#overlap });
    if (chunks.length > 0) {
      const embeddings = await this.#embedder.embedBatch(chunks.map((c) => c.text));
      const rows: NewFileChunk[] = chunks.map((c, i) => ({
        fileId,
        userId: input.userId,
        workspaceId: input.workspaceId,
        index: c.index,
        content: c.text,
        charStart: c.charStart,
        tokens: c.tokens,
        embedding: embeddings[i]!.vector,
        embeddingModel: embeddings[i]!.model,
      }));
      await this.#repo.insertChunks(rows);
    }

    return { fileId, chunkCount: chunks.length };
  }

  async search(input: FileSearchInput): Promise<FileSearchHit[]> {
    const limit = input.limit ?? 8;
    const candidates = Math.max(20, limit * 3);
    const q = await this.#embedder.embed(input.query);
    const [vectorIds, textIds] = await Promise.all([
      this.#repo.vectorSearch(input.userId, input.workspaceId, q.vector, candidates),
      this.#repo.textSearch(input.userId, input.workspaceId, input.query, candidates),
    ]);
    const fused = reciprocalRankFusion([
      { source: 'vector', ids: vectorIds },
      { source: 'text', ids: textIds },
    ], { limit });
    if (fused.length === 0) return [];

    const rows = await this.#repo.loadChunks(input.userId, fused.map((f) => f.id));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const fileNames = new Map<string, string>();

    const hits: FileSearchHit[] = [];
    for (const f of fused) {
      const row = byId.get(f.id);
      if (!row) continue;
      if (!fileNames.has(row.fileId)) {
        const file = await this.#repo.getFile(input.userId, row.fileId);
        fileNames.set(row.fileId, file?.filename ?? 'unknown');
      }
      hits.push({ chunkId: row.id, fileId: row.fileId, filename: fileNames.get(row.fileId)!, workspaceId: row.workspaceId, text: row.content, score: f.score });
    }
    return hits;
  }

  listFiles(userId: string, workspaceId: string): ReturnType<FileRepo['listFiles']> {
    return this.#repo.listFiles(userId, workspaceId);
  }

  getOriginal(userId: string, fileId: string): Promise<Uint8Array | undefined> {
    return this.#repo.getFile(userId, fileId).then((f) => (f ? this.#blobs.get(f.blobHash) : undefined));
  }

  async delete(userId: string, fileId: string): Promise<void> {
    await this.#repo.deleteFile(userId, fileId);
  }
}

export type { FileChunkRow };
