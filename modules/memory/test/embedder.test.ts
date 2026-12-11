/**
 * P2-03 Embedder port + llama.cpp implementation (spec 3.1).
 * Embeddings run locally in every mode; the model id + dimension travel with
 * every vector so a model change is detected and forces re-indexing.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LlamaCppEmbedder, embeddingChanged, type Embedding } from '../src/embedder.ts';

type Call = { url: string; body: any };
function fakeFetch(respond: (c: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
    return respond({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
  };
  return { fetchImpl, calls };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

describe('LlamaCppEmbedder', () => {
  const vec = (v: number[][]) => ({ data: v.map((embedding, index) => ({ index, embedding })) });

  it('embeds a single text and tags it with model + dimension', async () => {
    const f = fakeFetch(() => json(vec([[0.1, 0.2, 0.3]])));
    const e = new LlamaCppEmbedder({ baseUrl: 'http://127.0.0.1:8082/', model: 'nomic-embed-text', fetch: f.fetchImpl });
    const out = await e.embed('hello');
    assert.equal(f.calls[0]!.url, 'http://127.0.0.1:8082/v1/embeddings');
    assert.deepEqual(f.calls[0]!.body, { model: 'nomic-embed-text', input: ['hello'] });
    assert.deepEqual(out.vector, [0.1, 0.2, 0.3]);
    assert.equal(out.model, 'nomic-embed-text');
    assert.equal(out.dimension, 3);
  });

  it('batch-embeds, restoring input order from the response indexes', async () => {
    const f = fakeFetch(() => json({ data: [{ index: 2, embedding: [1, 1] }, { index: 0, embedding: [1, 0] }, { index: 1, embedding: [0, 1] }] }));
    const e = new LlamaCppEmbedder({ baseUrl: 'http://x', model: 'm', fetch: f.fetchImpl });
    const out = await e.embedBatch(['a', 'b', 'c']);
    assert.deepEqual(out.map((o) => o.vector), [[1, 0], [0, 1], [1, 1]]);
  });

  it('returns an empty array for an empty batch without calling the server', async () => {
    const f = fakeFetch(() => json({}));
    const e = new LlamaCppEmbedder({ baseUrl: 'http://x', model: 'm', fetch: f.fetchImpl });
    assert.deepEqual(await e.embedBatch([]), []);
    assert.equal(f.calls.length, 0);
  });

  it('makes sure the server is up before each request (lazy start)', async () => {
    const order: string[] = [];
    const f = fakeFetch(() => { order.push('fetch'); return json(vec([[1]])); });
    const e = new LlamaCppEmbedder({ baseUrl: 'http://x', model: 'm', before: async () => { order.push('before'); }, fetch: f.fetchImpl });
    await e.embed('x');
    assert.deepEqual(order, ['before', 'fetch']);
  });

  it('reports a clear error when the server fails or cannot start', async () => {
    const bad = new LlamaCppEmbedder({ baseUrl: 'http://x', model: 'm', fetch: fakeFetch(() => json({ error: 'boom' }, 500)).fetchImpl });
    await assert.rejects(bad.embed('x'), /embed failed \(500\)/);
    const down = new LlamaCppEmbedder({ baseUrl: 'http://x', model: 'm', before: async () => { throw new Error('model did not start'); }, fetch: fakeFetch(() => json({})).fetchImpl });
    await assert.rejects(down.embed('x'), /model did not start/);
  });
});

describe('embeddingChanged', () => {
  const stored: Pick<Embedding, 'model' | 'dimension'> = { model: 'embeddinggemma', dimension: 768 };
  it('is false when model and dimension match', () => {
    assert.equal(embeddingChanged(stored, { model: 'embeddinggemma', dimension: 768 }), false);
  });
  it('is true when the model id changes (re-index required)', () => {
    assert.equal(embeddingChanged(stored, { model: 'nomic-embed-text', dimension: 768 }), true);
  });
  it('is true when the dimension changes', () => {
    assert.equal(embeddingChanged(stored, { model: 'embeddinggemma', dimension: 1024 }), true);
  });
});
