/**
 * Memory repository port (spec Module 05). The Postgres implementation lives in
 * @jarvis/database; MemoryService depends only on this interface so it can be
 * unit-tested with an in-memory fake. Retrieval is split into a vector search
 * and a text search; the service fuses them (RRF).
 */
import type { MemoryCategory, Provenance } from './importance.ts';

export interface MemoryRow {
  id: string;
  userId: string;
  workspaceId: string;
  category: MemoryCategory;
  provenance: Provenance;
  content: string;
  subject: string | null;
  importance: number;
  recurrence: number;
  pinned: boolean;
  confidence: number;
  embedding: number[];
  embeddingModel: string | null;
  supersededBy: string | null;
  expiresAt: number | null;
  lastAccessedAt: number;
  createdAt: number;
}

export interface NewMemoryRow {
  userId: string;
  workspaceId: string;
  category: MemoryCategory;
  provenance: Provenance;
  content: string;
  subject: string | null;
  importance: number;
  pinned: boolean;
  confidence: number;
  embedding: number[];
  embeddingModel: string;
  expiresAt: number | null;
}

export interface MemorySourceRow {
  memoryId: string;
  userId: string;
  sourceType: string;
  sourceId?: string;
  conversationId?: string;
  messageId?: string;
  trust: 'user' | 'system' | 'untrusted';
  excerpt?: string;
}

export interface MemoryRepo {
  insert(row: NewMemoryRow): Promise<string>;
  addSource(source: MemorySourceRow): Promise<void>;
  getById(userId: string, id: string): Promise<MemoryRow | undefined>;
  findActiveBySubject(userId: string, workspaceId: string, category: MemoryCategory, subject: string): Promise<MemoryRow | undefined>;
  /** Nearest neighbours by cosine distance, active rows only, best first. */
  vectorSearch(userId: string, workspaceId: string, embedding: number[], limit: number): Promise<string[]>;
  /** Full-text ranked matches, active rows only, best first. */
  textSearch(userId: string, workspaceId: string, query: string, limit: number): Promise<string[]>;
  loadMany(userId: string, ids: readonly string[]): Promise<MemoryRow[]>;
  bumpRecurrence(userId: string, id: string, importance: number): Promise<void>;
  supersede(userId: string, oldId: string, newId: string): Promise<void>;
  touchAccessed(userId: string, ids: readonly string[], at: number): Promise<void>;
  delete(userId: string, id: string): Promise<void>;
  deleteExpired(userId: string, now: number): Promise<number>;
}
