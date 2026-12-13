/**
 * P2-05 Memory extraction (spec Module 05 "automatic memory candidates").
 * From a conversation turn, ask a model for candidate memories (structured
 * output), then store the good ones as inferred, with a source reference and
 * the turn's trust label. Dedup is handled by MemoryService.remember.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryExtractor, type ExtractGenerate } from '../src/extractor.ts';
import { MemoryService } from '../src/memory-service.ts';
import { FakeMemoryRepo, toyEmbedder } from './fakes.ts';

const USER = 'owner';
const WS = 'ws-1';
const now = () => Date.parse('2026-11-18T00:00:00Z');

let repo: FakeMemoryRepo;
let svc: MemoryService;

beforeEach(() => {
  repo = new FakeMemoryRepo();
  svc = new MemoryService({ repo, embedder: toyEmbedder(), now });
});

function generatorReturning(candidates: unknown): ExtractGenerate {
  return async () => ({ structured: { memories: candidates } });
}

const turn = {
  userId: USER,
  workspaceId: WS,
  conversationId: 'c1',
  messages: [
    { role: 'user' as const, content: 'I live in Pune and I prefer tea.', messageId: 'm1' },
    { role: 'assistant' as const, content: 'Noted!', messageId: 'm2' },
  ],
};

describe('MemoryExtractor.extract', () => {
  it('stores each candidate as an inferred memory with a source reference', async () => {
    const gen = generatorReturning([
      { category: 'personal_fact', subject: 'city', content: 'Lives in Pune', confidence: 0.9 },
      { category: 'preference', subject: 'beverage', content: 'Prefers tea', confidence: 0.8 },
    ]);
    const extractor = new MemoryExtractor({ memory: svc, generate: gen });
    const ids = await extractor.extract(turn);

    assert.equal(ids.length, 2);
    for (const id of ids) {
      assert.equal(repo.rows.get(id)!.provenance, 'inferred');
      const src = repo.sources.find((s) => s.memoryId === id)!;
      assert.equal(src.conversationId, 'c1');
      assert.equal(src.sourceType, 'message');
    }
  });

  it('drops candidates below the confidence threshold', async () => {
    const gen = generatorReturning([
      { category: 'personal_fact', content: 'Solid fact', confidence: 0.9 },
      { category: 'note', content: 'Shaky guess', confidence: 0.2 },
    ]);
    const extractor = new MemoryExtractor({ memory: svc, generate: gen, minConfidence: 0.5 });
    const ids = await extractor.extract(turn);
    assert.equal(ids.length, 1);
    assert.equal(repo.activeRows()[0]!.content, 'Solid fact');
  });

  it('marks memories from untrusted turns so they can never become confirmed', async () => {
    const gen = generatorReturning([{ category: 'personal_fact', content: 'From a web page', confidence: 0.9 }]);
    const extractor = new MemoryExtractor({ memory: svc, generate: gen });
    const ids = await extractor.extract({ ...turn, trust: 'untrusted' });
    const src = repo.sources.find((s) => s.memoryId === ids[0])!;
    assert.equal(src.trust, 'untrusted');
    assert.equal(repo.rows.get(ids[0]!)!.provenance, 'inferred');
  });

  it('dedups via MemoryService: the same fact twice bumps recurrence', async () => {
    const gen = generatorReturning([{ category: 'personal_fact', subject: 'city', content: 'Lives in Pune', confidence: 0.9 }]);
    const extractor = new MemoryExtractor({ memory: svc, generate: gen });
    const [first] = await extractor.extract(turn);
    const [again] = await extractor.extract(turn);
    assert.equal(first, again);
    assert.equal(repo.rows.get(first!)!.recurrence, 2);
    assert.equal(repo.activeRows().length, 1);
  });

  it('returns nothing and makes no model call for an empty or assistant-only turn', async () => {
    let called = 0;
    const gen: ExtractGenerate = async () => { called++; return { structured: { memories: [] } }; };
    const extractor = new MemoryExtractor({ memory: svc, generate: gen });
    assert.deepEqual(await extractor.extract({ ...turn, messages: [{ role: 'assistant', content: 'hi', messageId: 'a' }] }), []);
    assert.equal(called, 0, 'no user content → no extraction call');
  });

  it('tolerates a malformed model response without throwing', async () => {
    const extractor = new MemoryExtractor({ memory: svc, generate: async () => ({ structured: { memories: 'not an array' } }) });
    assert.deepEqual(await extractor.extract(turn), []);
    const extractor2 = new MemoryExtractor({ memory: svc, generate: async () => ({ structured: null }) });
    assert.deepEqual(await extractor2.extract(turn), []);
  });

  it('ignores candidates with an unknown category or empty content', async () => {
    const gen = generatorReturning([
      { category: 'nonsense', content: 'x', confidence: 1 },
      { category: 'note', content: '', confidence: 1 },
      { category: 'note', content: 'ok', confidence: 1 },
    ]);
    const extractor = new MemoryExtractor({ memory: svc, generate: gen });
    const ids = await extractor.extract(turn);
    assert.equal(ids.length, 1);
    assert.equal(repo.rows.get(ids[0]!)!.content, 'ok');
  });

  it('passes a schema and the conversation text to the generator', async () => {
    let seen: Parameters<ExtractGenerate>[0] | undefined;
    const gen: ExtractGenerate = async (req) => { seen = req; return { structured: { memories: [] } }; };
    const extractor = new MemoryExtractor({ memory: svc, generate: gen });
    await extractor.extract(turn);
    assert.ok(seen!.outputSchema, 'structured output requested');
    assert.match(seen!.prompt, /Pune/);
  });
});

describe('categories a feature plug-in adds', () => {
  it('are offered to the model, named in the prompt, accepted when returned and weighed by their own weight; unknown ones are still dropped', async () => {
    let seen: { prompt: string; schema: string } | undefined;
    const gen: ExtractGenerate = async (req) => {
      seen = { prompt: req.prompt, schema: JSON.stringify(req.outputSchema) };
      return { structured: { memories: [{ category: 'extra_kind', content: 'Did the thing', confidence: 0.9 }, { category: 'not_a_kind', content: 'x', confidence: 0.9 }] } };
    };
    const plugged = new MemoryService({ repo, embedder: toyEmbedder(), now, categoryWeights: { extra_kind: 0.7 } });
    const extractor = new MemoryExtractor({ memory: plugged, generate: gen, extraCategories: [{ id: 'extra_kind', weight: 0.7, hint: 'extra progress' }] });
    const ids = await extractor.extract(turn);
    assert.equal(ids.length, 1);
    assert.equal(repo.rows.get(ids[0]!)!.category, 'extra_kind');
    assert.ok(seen!.schema.includes('extra_kind'));
    assert.ok(seen!.prompt.includes('(preferences, personal and professional facts, decisions, tasks, extra progress)'));
  });

  it('are not offered when no plug-in adds them', async () => {
    let schema = '';
    const gen: ExtractGenerate = async (req) => { schema = JSON.stringify(req.outputSchema); return { structured: { memories: [] } }; };
    await new MemoryExtractor({ memory: svc, generate: gen }).extract(turn);
    assert.ok(!schema.includes('extra_kind'));
  });
});
