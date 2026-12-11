/**
 * P2-08 FileService: ingest (preserve original → parse → chunk → embed → store)
 * and search (hybrid over chunks). Tested with in-memory ports + toy embedder.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FileService } from '../src/file-service.ts';
import { toyEmbedder } from '../../memory/test/fakes.ts';
import { FakeBlobStore, FakeFileRepo, fakeParser } from './fakes.ts';

const USER = 'owner';
const WS = 'ws-1';

let repo: FakeFileRepo;
let blobs: FakeBlobStore;
let svc: FileService;

beforeEach(() => {
  repo = new FakeFileRepo();
  blobs = new FakeBlobStore();
  svc = new FileService({
    repo,
    blobs,
    embedder: toyEmbedder(),
    parser: fakeParser({ 'notes.md': 'The user uses Postgres database.\n\nThey deploy on Windows with Tauri.' }),
    chunkMaxTokens: 8,
    now: () => Date.parse('2026-11-18T00:00:00Z'),
  });
});

const bytes = (s: string) => new TextEncoder().encode(s);

describe('ingest', () => {
  it('preserves the original bytes in the blob store and never mutates them', async () => {
    const original = bytes('raw file contents');
    const { fileId } = await svc.ingest({ userId: USER, workspaceId: WS, filename: 'notes.md', mediaType: 'text/markdown', bytes: original });
    const file = repo.files.get(fileId)!;
    assert.ok(file.blobHash);
    assert.deepEqual(await blobs.get(file.blobHash), original);
    assert.equal(file.filename, 'notes.md');
    assert.equal(file.mediaType, 'text/markdown');
  });

  it('parses, chunks and embeds, storing one embedded chunk row per chunk', async () => {
    const { fileId, chunkCount } = await svc.ingest({ userId: USER, workspaceId: WS, filename: 'notes.md', mediaType: 'text/markdown', bytes: bytes('x') });
    assert.ok(chunkCount >= 2);
    const chunks = repo.chunksFor(fileId);
    assert.equal(chunks.length, chunkCount);
    for (const c of chunks) {
      assert.ok(c.embedding.length > 0);
      assert.equal(c.embeddingModel, 'toy');
      assert.ok(c.content.length > 0);
    }
    assert.deepEqual(chunks.map((c) => c.index), chunks.map((_, i) => i));
  });

  it('is idempotent on identical bytes: the blob is content-addressed, not duplicated', async () => {
    await svc.ingest({ userId: USER, workspaceId: WS, filename: 'a.md', mediaType: 'text/markdown', bytes: bytes('same') });
    await svc.ingest({ userId: USER, workspaceId: WS, filename: 'b.md', mediaType: 'text/markdown', bytes: bytes('same') });
    assert.equal(blobs.size(), 1, 'same bytes stored once');
    assert.equal(repo.files.size, 2, 'but two file records');
  });

  it('records parse metadata (page count, title) when the parser provides it', async () => {
    svc = new FileService({ repo, blobs, embedder: toyEmbedder(), parser: fakeParser({ 'doc.pdf': 'Body text here.' }, { pageCount: 3, title: 'My Doc' }) });
    const { fileId } = await svc.ingest({ userId: USER, workspaceId: WS, filename: 'doc.pdf', mediaType: 'application/pdf', bytes: bytes('x') });
    const file = repo.files.get(fileId)!;
    assert.equal(file.pageCount, 3);
    assert.equal(file.title, 'My Doc');
  });

  it('surfaces a parser failure without storing a half-ingested file', async () => {
    svc = new FileService({ repo, blobs, embedder: toyEmbedder(), parser: { async parse() { throw new Error('unsupported format'); } } });
    await assert.rejects(svc.ingest({ userId: USER, workspaceId: WS, filename: 'bad.xyz', mediaType: 'application/x-foo', bytes: bytes('x') }), /unsupported/);
    assert.equal(repo.files.size, 0);
    assert.equal(repo.chunkCount(), 0);
  });
});

describe('search', () => {
  beforeEach(async () => {
    await svc.ingest({ userId: USER, workspaceId: WS, filename: 'notes.md', mediaType: 'text/markdown', bytes: bytes('x') });
  });

  it('finds the chunk relevant to a query and returns its file reference', async () => {
    const hits = await svc.search({ userId: USER, workspaceId: WS, query: 'which database', limit: 3 });
    assert.ok(hits.length > 0);
    assert.match(hits[0]!.text, /Postgres/);
    assert.ok(hits[0]!.fileId);
    assert.equal(hits[0]!.filename, 'notes.md');
  });

  it('scopes search to the workspace', async () => {
    await svc.ingest({ userId: USER, workspaceId: 'ws-other', filename: 'other.md', mediaType: 'text/markdown', bytes: bytes('secret postgres data') });
    const hits = await svc.search({ userId: USER, workspaceId: WS, query: 'postgres', limit: 10 });
    assert.ok(hits.every((h) => h.workspaceId === WS));
  });
});

describe('delete', () => {
  it('removes the file and its chunks', async () => {
    const { fileId } = await svc.ingest({ userId: USER, workspaceId: WS, filename: 'notes.md', mediaType: 'text/markdown', bytes: bytes('x') });
    await svc.delete(USER, fileId);
    assert.ok(!repo.files.has(fileId));
    assert.equal(repo.chunksFor(fileId).length, 0);
  });
});
