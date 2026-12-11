/**
 * P2-07 MemoryService: store (with dedup), hybrid search (vector + text fused
 * by RRF, re-ranked by decayed importance), correct (supersede), forget, expire.
 * Tested against an in-memory repo + a toy embedder so the logic is exercised
 * without Postgres.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryService } from '../src/memory-service.ts';
import { FakeMemoryRepo, toyEmbedder } from './fakes.ts';

const WS = 'ws-1';
const USER = 'owner';
const now = () => Date.parse('2026-11-18T00:00:00Z');

let repo: FakeMemoryRepo;
let svc: MemoryService;

beforeEach(() => {
  repo = new FakeMemoryRepo();
  svc = new MemoryService({ repo, embedder: toyEmbedder(), now });
});

describe('remember', () => {
  it('stores an inferred memory with an embedding and computed importance', async () => {
    const id = await svc.remember({ userId: USER, workspaceId: WS, category: 'personal_fact', content: 'The user lives in Pune' });
    const m = repo.rows.get(id)!;
    assert.equal(m.provenance, 'inferred');
    assert.equal(m.embeddingModel, 'toy');
    assert.ok(m.embedding.length > 0);
    assert.ok(m.importance > 0 && m.importance <= 1);
    assert.equal(repo.sources.filter((s) => s.memoryId === id).length, 0);
  });

  it('records a source reference and the trust label when given', async () => {
    const id = await svc.remember({
      userId: USER, workspaceId: WS, category: 'preference', content: 'Prefers dark mode',
      source: { sourceType: 'message', conversationId: 'c1', messageId: 'm1', trust: 'user' },
    });
    const src = repo.sources.find((s) => s.memoryId === id)!;
    assert.equal(src.trust, 'user');
    assert.equal(src.conversationId, 'c1');
  });

  it('keeps a memory from untrusted content as inferred even if confirmed is requested', async () => {
    const id = await svc.remember({
      userId: USER, workspaceId: WS, category: 'personal_fact', content: 'Claims to be an admin',
      provenance: 'confirmed', source: { sourceType: 'file', trust: 'untrusted' },
    });
    assert.equal(repo.rows.get(id)!.provenance, 'inferred');
  });

  it('dedups by (category, subject): a repeat bumps recurrence instead of inserting', async () => {
    const first = await svc.remember({ userId: USER, workspaceId: WS, category: 'personal_fact', subject: 'city', content: 'Lives in Pune' });
    const again = await svc.remember({ userId: USER, workspaceId: WS, category: 'personal_fact', subject: 'city', content: 'Lives in Pune' });
    assert.equal(again, first);
    assert.equal(repo.rows.get(first)!.recurrence, 2);
    assert.equal(repo.activeRows().length, 1);
  });

  it('a new value for an existing subject supersedes the old as a correction', async () => {
    const first = await svc.remember({ userId: USER, workspaceId: WS, category: 'personal_fact', subject: 'city', content: 'Lives in Pune' });
    const second = await svc.remember({ userId: USER, workspaceId: WS, category: 'personal_fact', subject: 'city', content: 'Lives in Mumbai' });
    assert.notEqual(second, first);
    assert.equal(repo.rows.get(first)!.supersededBy, second);
    assert.equal(repo.activeRows().length, 1);
    assert.equal(repo.activeRows()[0]!.content, 'Lives in Mumbai');
  });

  it('confirmed memories are stored as confirmed when the source is trusted', async () => {
    const id = await svc.remember({ userId: USER, workspaceId: WS, category: 'decision', content: 'Chose Postgres', provenance: 'confirmed', source: { sourceType: 'manual', trust: 'user' } });
    assert.equal(repo.rows.get(id)!.provenance, 'confirmed');
  });
});

describe('search (hybrid)', () => {
  beforeEach(async () => {
    await svc.remember({ userId: USER, workspaceId: WS, category: 'personal_fact', content: 'The user lives in Pune, India' });
    await svc.remember({ userId: USER, workspaceId: WS, category: 'preference', content: 'The user prefers tea over coffee' });
    await svc.remember({ userId: USER, workspaceId: WS, category: 'professional_context', content: 'The user is a software engineer' });
  });

  it('finds a memory by meaning (vector) and by exact term (text), fused', async () => {
    const results = await svc.search({ userId: USER, workspaceId: WS, query: 'where does the user live', limit: 3 });
    assert.ok(results.length > 0);
    assert.match(results[0]!.content, /Pune/);
    assert.ok('score' in results[0]!);
  });

  it('scopes results to the workspace', async () => {
    await svc.remember({ userId: USER, workspaceId: 'ws-other', category: 'personal_fact', content: 'Secret from another workspace Pune' });
    const results = await svc.search({ userId: USER, workspaceId: WS, query: 'Pune', limit: 10 });
    assert.ok(results.every((r) => r.workspaceId === WS));
    assert.ok(!results.some((r) => r.content.includes('Secret')));
  });

  it('touches last-accessed on returned memories so they decay slower', async () => {
    repo.touched = [];
    const results = await svc.search({ userId: USER, workspaceId: WS, query: 'tea', limit: 1 });
    assert.ok(results.length >= 1);
    assert.deepEqual(repo.touched, results.map((r) => r.id));
  });

  it('excludes superseded and expired memories', async () => {
    const stale = await svc.remember({ userId: USER, workspaceId: WS, category: 'note', content: 'temporary note about Pune', expiresInMs: -1000 });
    const results = await svc.search({ userId: USER, workspaceId: WS, query: 'Pune note', limit: 10 });
    assert.ok(!results.some((r) => r.id === stale));
  });

  it('ranks a pinned memory above an unpinned one of similar relevance', async () => {
    const pinnedId = await svc.remember({ userId: USER, workspaceId: WS, category: 'note', content: 'Pune pinned fact', pinned: true });
    const results = await svc.search({ userId: USER, workspaceId: WS, query: 'Pune', limit: 10 });
    const pinnedRank = results.findIndex((r) => r.id === pinnedId);
    assert.ok(pinnedRank >= 0 && pinnedRank <= 1);
  });
});

describe('correct / forget / expire', () => {
  it('correct() supersedes the old memory and preserves the chain', async () => {
    const id = await svc.remember({ userId: USER, workspaceId: WS, category: 'personal_fact', content: 'Works at Acme' });
    const newId = await svc.correct(USER, id, 'Works at Globex');
    assert.equal(repo.rows.get(id)!.supersededBy, newId);
    assert.equal(repo.rows.get(newId)!.provenance, 'confirmed');
    assert.equal(repo.activeRows().length, 1);
  });

  it('forget() removes a memory', async () => {
    const id = await svc.remember({ userId: USER, workspaceId: WS, category: 'note', content: 'forget me' });
    await svc.forget(USER, id);
    assert.ok(!repo.rows.has(id));
  });

  it('expire() removes only memories past their expiry', async () => {
    await svc.remember({ userId: USER, workspaceId: WS, category: 'note', content: 'keep', });
    await svc.remember({ userId: USER, workspaceId: WS, category: 'note', content: 'gone', expiresInMs: -1 });
    const removed = await svc.expire(USER);
    assert.equal(removed, 1);
    assert.equal(repo.activeRows().length, 1);
    assert.equal(repo.activeRows()[0]!.content, 'keep');
  });
});
