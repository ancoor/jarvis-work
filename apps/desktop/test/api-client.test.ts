import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { Api, ApiError } from '../src/api.ts';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
// The constructor is private for callers (they use Api.connect()), but a test can build one against a stub.
const make = (): Api => new (Api as unknown as new (i: { port: number; token: string }) => Api)({ port: 1, token: 't' });
const stub = (res: Response): void => { globalThis.fetch = (async () => res) as typeof fetch; };

test('an action that returns nothing (dismiss, delete) answers 204 and is a success, not a parse error', async () => {
  stub(new Response(null, { status: 204 }));
  assert.equal(await make().deleteNotification('n1'), undefined);
  stub(new Response(null, { status: 204 }));
  assert.equal(await make().deleteTask('t1'), undefined);
});

test('an empty 200 body is also a success with nothing in it, and a JSON body is still read', async () => {
  stub(new Response('', { status: 200 }));
  assert.equal(await make().deleteNotification('n1'), undefined);
  stub(new Response(JSON.stringify({ text: 'hello' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  assert.deepEqual(await make().restructureBrief('some brief text here'), { text: 'hello' });
});

test('a failure is still an error, carrying the status and what the server said', async () => {
  stub(new Response(JSON.stringify({ error: { code: 'no_model', message: 'No AI model is available.' } }), { status: 503 }));
  await assert.rejects(make().restructureBrief('some brief text here'), (e: unknown) => e instanceof ApiError && e.status === 503 && /No AI model/.test(e.message));
});
