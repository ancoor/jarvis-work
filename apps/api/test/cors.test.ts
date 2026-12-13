/**
 * The desktop webview (tauri.localhost, or the Vite dev server) is a different
 * origin from the API on 127.0.0.1:<port>, and every call carries an
 * authorization header, so the browser preflights. Regression: the API
 * answered the preflight with 405 and the app never got past "Starting".
 * CORS is only for the shell's own origins; the bearer token stays the gate.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { App } from '../src/http.ts';

const TOKEN = 'test-token';
const SHELL = 'http://tauri.localhost';
let server: Server;
let base: string;

before(async () => {
  const app = new App({ token: TOKEN, publicPaths: ['/health'], allowedOrigins: [SHELL], log: () => {} });
  app.get('/health', async () => ({ ok: true }));
  app.post('/things', async () => ({ made: true }));
  app.post('/stream', async (_ctx, res) => {
    const sse = res.sse();
    sse.send('delta', { text: 'hi' });
    sse.close();
  });
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => { server.closeAllConnections(); server.close(); });

const preflight = (path: string, origin: string) =>
  fetch(base + path, {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' },
  });

describe('CORS for the desktop webview', () => {
  it('answers the preflight from the shell origin without a token', async () => {
    const res = await preflight('/things', SHELL);
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), SHELL);
    assert.match(res.headers.get('access-control-allow-methods') ?? '', /POST/);
    assert.match(res.headers.get('access-control-allow-headers') ?? '', /authorization/i);
    assert.match(res.headers.get('vary') ?? '', /origin/i);
  });

  it('adds the allow-origin header to real responses, including SSE streams and errors', async () => {
    const ok = await fetch(`${base}/things`, { method: 'POST', headers: { origin: SHELL, authorization: `Bearer ${TOKEN}` } });
    assert.equal(ok.headers.get('access-control-allow-origin'), SHELL);
    await ok.text();
    const sse = await fetch(`${base}/stream`, { method: 'POST', headers: { origin: SHELL, authorization: `Bearer ${TOKEN}` } });
    assert.equal(sse.headers.get('access-control-allow-origin'), SHELL);
    await sse.text();
    const denied = await fetch(`${base}/things`, { method: 'POST', headers: { origin: SHELL } });
    assert.equal(denied.status, 401, 'CORS never replaces the token');
    assert.equal(denied.headers.get('access-control-allow-origin'), SHELL, 'so the UI can read the 401');
    await denied.text();
  });

  it('gives other origins nothing', async () => {
    const res = await preflight('/things', 'https://evil.example');
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    const get = await fetch(`${base}/health`, { headers: { origin: 'https://evil.example' } });
    assert.equal(get.headers.get('access-control-allow-origin'), null);
    await get.text();
  });

  it('requests without an Origin (CLI, server-to-server) are unaffected', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    await res.text();
  });
});
