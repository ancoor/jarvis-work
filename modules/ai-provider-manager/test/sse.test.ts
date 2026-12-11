import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseSse } from '../src/adapters/sse.ts';

function stream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
}

async function collect(s: ReadableStream<Uint8Array>) {
  const out = [];
  for await (const m of parseSse(s)) out.push(m);
  return out;
}

describe('parseSse', () => {
  it('parses event/data pairs, defaulting the event name to "message"', async () => {
    const out = await collect(stream(['event: a\ndata: {"x":1}\n\ndata: plain\n\n']));
    assert.deepEqual(out, [{ event: 'a', data: '{"x":1}' }, { event: 'message', data: 'plain' }]);
  });

  it('joins multi-line data, skips comments, and handles chunk boundaries anywhere', async () => {
    const text = ': comment\nevent: e\ndata: line1\ndata: line2\n\n';
    const out = await collect(stream([...text].map((ch) => ch)));
    assert.deepEqual(out, [{ event: 'e', data: 'line1\nline2' }]);
  });

  it('flushes a final block without a trailing blank line', async () => {
    const out = await collect(stream(['event: last\ndata: x']));
    assert.deepEqual(out, [{ event: 'last', data: 'x' }]);
  });

  it('decodes multi-byte UTF-8 split across chunks', async () => {
    const bytes = new TextEncoder().encode('data: héllo wörld\n\n');
    const s = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 8)); // splits inside "é"
        c.enqueue(bytes.slice(8));
        c.close();
      },
    });
    const out = await collect(s);
    assert.deepEqual(out, [{ event: 'message', data: 'héllo wörld' }]);
  });
});
