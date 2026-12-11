/** The workspace you were in is remembered across restarts: kept in a file in the data folder, and only a workspace that still exists counts. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { UiState } from '../src/ui-state.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
let server: Server;
let base: string;
let dir = '';
let work = '';
let home = '';
const store = new MemoryStore();

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

async function start(): Promise<void> {
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const services = { store, router, adapters: { create: () => { throw new Error('unused'); } }, uiState: new UiState(dir) } as unknown as Services;
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jui-'));
  await start();
  await call('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
  home = (await call('POST', '/api/v1/workspaces', { name: 'Home', type: 'personal' })).body.id;
  work = (await call('POST', '/api/v1/workspaces', { name: 'Acme', type: 'company' })).body.id;
});
after(() => { server?.close(); });

describe('remembered workspace', () => {
  it('nothing is remembered at first; choosing a workspace is remembered, and it is still there after the app restarts', async () => {
    assert.deepEqual((await call('GET', '/api/v1/ui/workspace')).body, { id: null });
    assert.equal((await call('PUT', '/api/v1/ui/workspace', { id: work })).status, 200);
    assert.deepEqual((await call('GET', '/api/v1/ui/workspace')).body, { id: work });
    // A restart: a new server on the same data folder.
    server.close();
    await start();
    assert.deepEqual((await call('GET', '/api/v1/ui/workspace')).body, { id: work }, 'the app starts where it was left');
    await call('PUT', '/api/v1/ui/workspace', { id: home });
    assert.deepEqual((await call('GET', '/api/v1/ui/workspace')).body, { id: home });
  });

  it('refuses a workspace that does not exist or is not a plain id', async () => {
    assert.equal((await call('PUT', '/api/v1/ui/workspace', { id: 'missing' })).status, 404);
    assert.equal((await call('PUT', '/api/v1/ui/workspace', { id: '../../etc/passwd' })).status, 404);
    assert.deepEqual((await call('GET', '/api/v1/ui/workspace')).body, { id: home }, 'a refused choice changes nothing');
  });

  it('a remembered workspace that has since been removed is not offered', async () => {
    const ui = new UiState(dir);
    await ui.setActiveWorkspace('00000000-0000-0000-0000-000000000000');
    assert.deepEqual((await call('GET', '/api/v1/ui/workspace')).body, { id: null });
    await assert.rejects(ui.setActiveWorkspace('has space'), /not a workspace id/);
  });
});
