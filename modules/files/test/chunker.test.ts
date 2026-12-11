/**
 * P2-08 Document chunking. Split parsed document text into overlapping,
 * token-bounded chunks that respect structure (paragraph / heading boundaries)
 * so each chunk embeds cleanly and retrieval returns coherent passages.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chunkText } from '../src/chunker.ts';

// 1 token per whitespace word.
const count = (s: string) => (s.trim() === '' ? 0 : s.trim().split(/\s+/).length);
const words = (n: number, tag = 'w') => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ');

describe('chunkText', () => {
  it('returns one chunk for short text', () => {
    const chunks = chunkText('hello world', { countTokens: count, maxTokens: 100 });
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]!.text, 'hello world');
    assert.equal(chunks[0]!.index, 0);
    assert.equal(chunks[0]!.tokens, 2);
  });

  it('splits long text into chunks within the token budget', () => {
    const chunks = chunkText(words(100), { countTokens: count, maxTokens: 30, overlapTokens: 0 });
    assert.ok(chunks.length >= 4);
    for (const c of chunks) assert.ok(c.tokens <= 30, `chunk ${c.index} over budget: ${c.tokens}`);
    assert.deepEqual(chunks.map((c) => c.index), chunks.map((_, i) => i));
  });

  it('prefers paragraph boundaries over splitting mid-paragraph', () => {
    const text = `${words(10, 'a')}\n\n${words(10, 'b')}\n\n${words(10, 'c')}`;
    const chunks = chunkText(text, { countTokens: count, maxTokens: 12, overlapTokens: 0 });
    // Each ~10-word paragraph should land in its own chunk, not be cut across.
    assert.ok(chunks.some((c) => c.text.includes('a0') && c.text.includes('a9') && !c.text.includes('b0')));
  });

  it('keeps a heading with the text that follows it', () => {
    const text = `# Section One\n${words(5, 's1')}\n\n# Section Two\n${words(5, 's2')}`;
    const chunks = chunkText(text, { countTokens: count, maxTokens: 10, overlapTokens: 0 });
    const withHeading = chunks.find((c) => c.text.includes('Section One'));
    assert.ok(withHeading!.text.includes('s10'), 'heading stays with its body');
  });

  it('adds overlap between consecutive chunks for context continuity', () => {
    const chunks = chunkText(words(60), { countTokens: count, maxTokens: 20, overlapTokens: 5 });
    assert.ok(chunks.length >= 3);
    // The tail of chunk i reappears at the head of chunk i+1.
    const tail = chunks[0]!.text.split(/\s+/).slice(-5);
    assert.ok(tail.every((w) => chunks[1]!.text.includes(w)), 'overlap carried forward');
  });

  it('hard-splits a single oversized paragraph (no infinite loop)', () => {
    const chunks = chunkText(words(50, 'x'), { countTokens: count, maxTokens: 10, overlapTokens: 0 });
    assert.ok(chunks.length >= 5);
    for (const c of chunks) assert.ok(c.tokens <= 10);
    assert.equal(chunks.map((c) => c.text.split(/\s+/).length).reduce((a, b) => a + b, 0), 50);
  });

  it('ignores empty input', () => {
    assert.deepEqual(chunkText('', { countTokens: count, maxTokens: 10 }), []);
    assert.deepEqual(chunkText('   \n\n  ', { countTokens: count, maxTokens: 10 }), []);
  });

  it('records a character offset for each chunk', () => {
    const chunks = chunkText(words(40), { countTokens: count, maxTokens: 15, overlapTokens: 0 });
    assert.equal(chunks[0]!.charStart, 0);
    assert.ok(chunks[1]!.charStart > 0);
  });
});
