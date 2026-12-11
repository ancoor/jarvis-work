/**
 * The request AbortSignal handed to handlers (and on to provider fetches) must
 * fire only when the client goes away, never just because the request body was
 * read. Regression: wiring it to `req.on('close')` aborted every POST as soon as
 * its JSON body was consumed, so real provider streams failed instantly.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { request } from 'node:http';
import { App } from '../src/http.ts';

const TOKEN = 'test-token';
let server: Server;
let base: string;
let lastSignal: AbortSignal | undefined;
let releaseSlow: (() => void) | undefined;

before(async () => {
  const app = new App({ token: TOKEN, log: () => {} });
  app.post('/echo', async (ctx) => {
    await new Promise((r) => setTimeout(r, 30)); // body already read; give 'close' a chance to fire
    return { aborted: ctx.signal.aborted };
  });
  app.post('/slow', async (ctx) => {
    lastSignal = ctx.signal;
    await new Promise<void>((r) => { releaseSlow = r; ctx.signal.addEventListener('abort', () => r()); });
    return { ok: true };
  });
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => { server.closeAllConnections(); server.close(); });

describe('request abort signal', () => {
  it('is not aborted after the POST body has been read', async () => {
    const res = await fetch(`${base}/echo`, {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi' }),
    });
    assert.deepEqual(await res.json(), { aborted: false });
  });

  it('aborts when the client disconnects mid-request', async () => {
    const u = new URL(`${base}/slow`);
    const req = request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' } });
    req.on('error', () => {});
    req.end('{}');
    for (let i = 0; i < 100 && !lastSignal; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(lastSignal, 'handler started');
    assert.equal(lastSignal.aborted, false);
    req.destroy();
    for (let i = 0; i < 100 && !lastSignal.aborted; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(lastSignal.aborted, true, 'client disconnect aborts the signal');
    releaseSlow?.();
  });
});
