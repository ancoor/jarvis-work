/**
 * P2-01 Reciprocal rank fusion (spec 2.1 / Module 05: hybrid pgvector + FTS).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reciprocalRankFusion, type RankedList } from '../src/fusion.ts';

const ids = (r: { id: string }[]) => r.map((x) => x.id);

describe('reciprocalRankFusion', () => {
  it('fuses two ranked lists so items ranked well in both rise to the top', () => {
    const vector: RankedList = { source: 'vector', ids: ['a', 'b', 'c', 'd'] };
    const text: RankedList = { source: 'text', ids: ['c', 'a', 'e'] };
    const out = reciprocalRankFusion([vector, text]);
    // 'a' (ranks 1 and 2) and 'c' (ranks 3 and 1) score highest.
    assert.deepEqual(ids(out).slice(0, 2).sort(), ['a', 'c']);
    assert.ok(ids(out).includes('e') && ids(out).includes('d'));
  });

  it('is deterministic and breaks score ties by first-seen order', () => {
    const l1: RankedList = { source: 'vector', ids: ['x', 'y'] };
    const l2: RankedList = { source: 'text', ids: ['y', 'x'] };
    const out = reciprocalRankFusion([l1, l2]);
    // Both tie on score; x was seen first (rank 1 in l1).
    assert.deepEqual(ids(out), ['x', 'y']);
    assert.deepEqual(out, reciprocalRankFusion([l1, l2]));
  });

  it('respects the k constant: larger k flattens the contribution of top ranks', () => {
    const lists: RankedList[] = [{ source: 'vector', ids: ['a', 'b'] }, { source: 'text', ids: ['b', 'a'] }];
    const small = reciprocalRankFusion(lists, { k: 1 });
    assert.ok(small[0]!.score > reciprocalRankFusion(lists, { k: 100 })[0]!.score);
  });

  it('applies per-source weights', () => {
    const vector: RankedList = { source: 'vector', ids: ['a', 'b'] };
    const text: RankedList = { source: 'text', ids: ['b', 'a'] };
    const out = reciprocalRankFusion([vector, text], { weights: { vector: 3, text: 1 } });
    assert.equal(out[0]!.id, 'a', 'vector-favoured item wins when vector is weighted up');
  });

  it('handles empty and single-list inputs', () => {
    assert.deepEqual(reciprocalRankFusion([]), []);
    assert.deepEqual(ids(reciprocalRankFusion([{ source: 'vector', ids: ['a', 'b'] }])), ['a', 'b']);
  });

  it('caps output with limit after fusing', () => {
    const out = reciprocalRankFusion([{ source: 'vector', ids: ['a', 'b', 'c', 'd'] }], { limit: 2 });
    assert.equal(out.length, 2);
  });

  it('carries each id score so callers can threshold', () => {
    const out = reciprocalRankFusion([{ source: 'vector', ids: ['a'] }], { k: 60 });
    assert.ok(Math.abs(out[0]!.score - 1 / 61) < 1e-9);
  });
});
