/**
 * P2-08 loose end: file endpoints over HTTP, backed by a real FileService on
 * in-memory ports (blob store, repo, toy embedder, fake parser).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { FileService } from '@jarvis/files';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import { toyEmbedder } from '../../../modules/memory/test/fakes.ts';
import { FakeBlobStore, FakeFileRepo, fakeParser } from '../../../modules/files/test/fakes.ts';
import type { Files, Services } from '../src/services.ts';

const TOKEN = 'test-token';
let store: MemoryStore;
let server: Server;
let base: string;
let workspaceId: string;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}
const b64 = (s: string) => Buffer.from(s).toString('base64');

before(async () => {
  store = new MemoryStore();
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const files: Files = new FileService({
    repo: new FakeFileRepo(),
    blobs: new FakeBlobStore(),
    embedder: toyEmbedder(),
    parser: fakeParser({ 'notes.md': 'The user uses Postgres as their database.\n\nThey deploy on Windows with Tauri.' }),
    chunkMaxTokens: 12,
  });
  const services: Services = { store, router, adapters: { create: () => { throw new Error('unused'); } }, files };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'Asia/Kolkata' });
  await api('POST', '/api/v1/workspaces', { name: 'Personal', type: 'personal' });
  workspaceId = (await api('GET', '/api/v1/workspaces')).body[0].id;
});

after(() => server.close());

describe('file endpoints', () => {
  it('uploads a file, preserving the original and indexing its chunks', async () => {
    const up = await api('POST', `/api/v1/workspaces/${workspaceId}/files`, { filename: 'notes.md', mediaType: 'text/markdown', dataBase64: b64('raw bytes') });
    assert.equal(up.status, 201);
    assert.ok(up.body.fileId);
    assert.ok(up.body.chunkCount >= 2);

    const list = await api('GET', `/api/v1/workspaces/${workspaceId}/files`);
    assert.equal(list.body.length, 1);
    assert.equal(list.body[0].filename, 'notes.md');
  });

  it('searches file chunks and returns the relevant passage with its file', async () => {
    const r = await api('GET', `/api/v1/workspaces/${workspaceId}/files/search?q=${encodeURIComponent('which database')}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.length > 0);
    assert.match(r.body[0].text, /Postgres/);
    assert.equal(r.body[0].filename, 'notes.md');
  });

  it('downloads the preserved original bytes', async () => {
    const list = await api('GET', `/api/v1/workspaces/${workspaceId}/files`);
    const id = list.body[0].id;
    const dl = await api('GET', `/api/v1/files/${id}/content`);
    assert.equal(Buffer.from(dl.body.dataBase64, 'base64').toString(), 'raw bytes');
  });

  it('rejects an empty or malformed upload', async () => {
    assert.equal((await api('POST', `/api/v1/workspaces/${workspaceId}/files`, { filename: 'x', mediaType: 'text/plain', dataBase64: '' })).status, 400);
    assert.equal((await api('POST', `/api/v1/workspaces/${workspaceId}/files`, { filename: 'x' })).status, 400);
  });

  it('404s for an unknown workspace', async () => {
    assert.equal((await api('POST', `/api/v1/workspaces/does-not-exist/files`, { filename: 'x', mediaType: 't', dataBase64: b64('y') })).status, 404);
  });

  it('deletes a file', async () => {
    const list = await api('GET', `/api/v1/workspaces/${workspaceId}/files`);
    const id = list.body[0].id;
    assert.equal((await api('DELETE', `/api/v1/files/${id}`)).status, 200);
    assert.equal((await api('GET', `/api/v1/workspaces/${workspaceId}/files`)).body.length, 0);
  });

  it('returns 503 when file support is not configured', async () => {
    const bare: Services = { store: new MemoryStore(), router: new Router({ adapterFor: async () => { throw new Error('x'); }, recorder: { record: () => {} } }), adapters: { create: () => { throw new Error('x'); } } };
    const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
    registerRoutes(app, bare);
    const srv = await app.listen(0);
    const p = (srv.address() as { port: number }).port;
    await fetch(`http://127.0.0.1:${p}/api/v1/setup`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ displayName: 'O', timeZone: 'UTC' }) });
    await fetch(`http://127.0.0.1:${p}/api/v1/workspaces`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'W', type: 'personal' }) });
    const ws = (await (await fetch(`http://127.0.0.1:${p}/api/v1/workspaces`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { id: string }[];
    const res = await fetch(`http://127.0.0.1:${p}/api/v1/workspaces/${ws[0]!.id}/files`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ filename: 'x', mediaType: 't', dataBase64: b64('y') }) });
    assert.equal(res.status, 503);
    srv.close();
  });
});
