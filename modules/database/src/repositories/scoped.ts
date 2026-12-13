/**
 * RLS-safe repository adapters. MemoryService and FileService hold a single repo
 * object, but every statement must run inside a per-user transaction so the
 * row-level security policies apply (Part 18 seam 2). These adapters implement
 * the MemoryRepo / FileRepo ports by opening a `db.withUser` transaction per
 * call, keyed on the userId that every port method already receives.
 */
import type { MemoryRepo, MemoryRow, MemorySourceRow, NewMemoryRow } from '@jarvis/memory';
import type { FileChunkRow, FileRecord, FileRepo, NewFileChunk, NewFileRecord } from '@jarvis/files';
import type { Database } from '../session.ts';
import { MemoryRepository } from './memories.ts';
import { FileRepository } from './files.ts';

/** A MemoryRepo whose every method runs in a transaction scoped to its userId. */
export function scopedMemoryRepo(db: Database): MemoryRepo {
  const run = <T>(userId: string, fn: (r: MemoryRepository) => Promise<T>): Promise<T> =>
    db.withUser({ userId }, (tx) => fn(new MemoryRepository(tx)));
  return {
    insert: (row: NewMemoryRow) => run(row.userId, (r) => r.insert(row)),
    addSource: (s: MemorySourceRow) => run(s.userId, (r) => r.addSource(s)),
    getById: (userId, id) => run(userId, (r) => r.getById(userId, id)),
    findActiveBySubject: (userId, ws, cat, subj) => run(userId, (r) => r.findActiveBySubject(userId, ws, cat, subj)),
    vectorSearch: (userId, ws, emb, limit) => run(userId, (r) => r.vectorSearch(userId, ws, emb, limit)),
    textSearch: (userId, ws, q, limit) => run(userId, (r) => r.textSearch(userId, ws, q, limit)),
    loadMany: (userId, ids) => run(userId, (r) => r.loadMany(userId, ids)),
    bumpRecurrence: (userId, id, imp) => run(userId, (r) => r.bumpRecurrence(userId, id, imp)),
    supersede: (userId, oldId, newId) => run(userId, (r) => r.supersede(userId, oldId, newId)),
    touchAccessed: (userId, ids, at) => run(userId, (r) => r.touchAccessed(userId, ids, at)),
    delete: (userId, id) => run(userId, (r) => r.delete(userId, id)),
    deleteExpired: (userId, now) => run(userId, (r) => r.deleteExpired(userId, now)),
  } satisfies MemoryRepo;
}

/** A FileRepo whose every method runs in a transaction scoped to its userId. */
export function scopedFileRepo(db: Database): FileRepo {
  const run = <T>(userId: string, fn: (r: FileRepository) => Promise<T>): Promise<T> =>
    db.withUser({ userId }, (tx) => fn(new FileRepository(tx)));
  return {
    insertFile: (row: NewFileRecord) => run(row.userId, (r) => r.insertFile(row)),
    insertChunks: (chunks: readonly NewFileChunk[]) => run(chunks[0]?.userId ?? '', (r) => r.insertChunks(chunks)),
    getFile: (userId, id) => run(userId, (r) => r.getFile(userId, id)),
    listFiles: (userId, ws) => run(userId, (r) => r.listFiles(userId, ws)),
    vectorSearch: (userId, ws, emb, limit) => run(userId, (r) => r.vectorSearch(userId, ws, emb, limit)),
    textSearch: (userId, ws, q, limit) => run(userId, (r) => r.textSearch(userId, ws, q, limit)),
    loadChunks: (userId, ids) => run(userId, (r) => r.loadChunks(userId, ids)),
    deleteFile: (userId, id) => run(userId, (r) => r.deleteFile(userId, id)),
  } satisfies FileRepo;
}

export type { MemoryRow, FileRecord, FileChunkRow };
