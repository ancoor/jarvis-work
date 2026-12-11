import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SidecarParser } from '../src/sidecar-parser.ts';

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (c: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    return respond({ url, init: init ?? {} });
  };
  return { fetchImpl, calls };
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

describe('SidecarParser', () => {
  it('posts multipart to /parse with the auth token and maps the result', async () => {
    const f = fakeFetch(() => json({ text: '# Title\nbody', pageCount: 3, title: 'Doc' }));
    const p = new SidecarParser({ baseUrl: 'http://127.0.0.1:9999/', token: 'tok', fetch: f.fetchImpl });
    const doc = await p.parse({ filename: 'a.pdf', mediaType: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) });

    assert.equal(f.calls[0]!.url, 'http://127.0.0.1:9999/parse');
    assert.equal((f.calls[0]!.init.headers as Record<string, string>)['authorization'], 'Bearer tok');
    assert.ok(f.calls[0]!.init.body instanceof FormData);
    assert.deepEqual(doc, { text: '# Title\nbody', pageCount: 3, title: 'Doc' });
  });

  it('omits optional fields when the sidecar does not provide them', async () => {
    const f = fakeFetch(() => json({ text: 'plain', pageCount: null, title: null }));
    const p = new SidecarParser({ baseUrl: 'http://127.0.0.1:9999', fetch: f.fetchImpl });
    const doc = await p.parse({ filename: 'a.txt', mediaType: 'text/plain', bytes: new Uint8Array([65]) });
    assert.deepEqual(doc, { text: 'plain' });
  });

  it('throws a clear error on a sidecar failure', async () => {
    const f = fakeFetch(() => json({ detail: 'bad' }, 500));
    const p = new SidecarParser({ baseUrl: 'http://127.0.0.1:9999', fetch: f.fetchImpl });
    await assert.rejects(p.parse({ filename: 'a', mediaType: 'x', bytes: new Uint8Array([1]) }), /parse failed \(500\)/);
  });

  it('throws when the sidecar is unreachable', async () => {
    const p = new SidecarParser({ baseUrl: 'http://127.0.0.1:9999', fetch: async () => { throw new TypeError('ECONNREFUSED'); } });
    await assert.rejects(p.parse({ filename: 'a', mediaType: 'x', bytes: new Uint8Array([1]) }), /unreachable/);
  });

  it('health() reports reachability', async () => {
    const up = new SidecarParser({ baseUrl: 'http://127.0.0.1:9999', fetch: fakeFetch(() => json({ ok: true })).fetchImpl });
    assert.equal(await up.health(), true);
    const down = new SidecarParser({ baseUrl: 'http://127.0.0.1:9999', fetch: async () => { throw new Error('down'); } });
    assert.equal(await down.health(), false);
  });
});
