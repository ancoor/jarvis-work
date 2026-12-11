/**
 * File module ports (spec Module 16). The parser is the Python Docling/MarkItDown
 * sidecar; the blob store is the local content-addressed store; the repo is
 * Postgres. FileService depends only on these interfaces.
 */

export interface ParseInput {
  filename: string;
  mediaType: string;
  bytes: Uint8Array;
}

export interface ParsedDocument {
  /** Extracted plain text / markdown. */
  text: string;
  pageCount?: number;
  title?: string;
}

export interface Parser {
  parse(input: ParseInput): Promise<ParsedDocument>;
}

/** Content-addressed blob store; preserves originals unchanged (spec Module 16). */
export interface BlobStore {
  /** Returns the content hash (the address). Storing identical bytes is idempotent. */
  put(bytes: Uint8Array): Promise<string>;
  get(hash: string): Promise<Uint8Array | undefined>;
}

export interface FileRecord {
  id: string;
  userId: string;
  workspaceId: string;
  filename: string;
  mediaType: string;
  blobHash: string;
  byteSize: number;
  pageCount: number | null;
  title: string | null;
  createdAt: number;
}

export interface NewFileRecord {
  userId: string;
  workspaceId: string;
  filename: string;
  mediaType: string;
  blobHash: string;
  byteSize: number;
  pageCount: number | null;
  title: string | null;
}

export interface NewFileChunk {
  fileId: string;
  userId: string;
  workspaceId: string;
  index: number;
  content: string;
  charStart: number;
  tokens: number;
  embedding: number[];
  embeddingModel: string;
}

export interface FileChunkRow extends NewFileChunk {
  id: string;
}

export interface FileRepo {
  insertFile(row: NewFileRecord): Promise<string>;
  insertChunks(chunks: readonly NewFileChunk[]): Promise<void>;
  getFile(userId: string, fileId: string): Promise<FileRecord | undefined>;
  listFiles(userId: string, workspaceId: string): Promise<FileRecord[]>;
  vectorSearch(userId: string, workspaceId: string, embedding: number[], limit: number): Promise<string[]>;
  textSearch(userId: string, workspaceId: string, query: string, limit: number): Promise<string[]>;
  loadChunks(userId: string, chunkIds: readonly string[]): Promise<FileChunkRow[]>;
  deleteFile(userId: string, fileId: string): Promise<void>;
}
