/** Repositories belong to a workspace: each workspace lists its own, older ones (no workspace) show everywhere until moved. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { DevRepoRegistry } from '../src/dev-repos.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
const WORK = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const HOME = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
let server: Server;
let base: string;
let dir: string;
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jws-'));
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, devRepos: new DevRepoRegistry(dir) } as unknown as Services;
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());

describe('workspace repositories', () => {
  it('a repository added in a workspace shows only there; older ones (no workspace) show everywhere', async () => {
    // an older entry, written the way earlier versions did, with no workspace
    await writeFile(join(dir, 'dev-repos.json'), JSON.stringify([{ id: 'old-1', name: 'legacy', path: join(dir, 'legacy'), checks: [] }]));
    const a = await api('POST', '/api/v1/dev/repos', { name: 'shop', path: join(dir, 'shop'), workspaceId: WORK });
    assert.equal(a.status, 201);
    assert.equal(a.body.workspaceId, WORK);
    const b = await api('POST', '/api/v1/dev/repos', { name: 'diary', path: join(dir, 'diary'), workspaceId: HOME });
    assert.equal(b.status, 201);
    const names = async (ws?: string) => ((await api('GET', `/api/v1/dev/repos${ws ? `?workspaceId=${ws}` : ''}`)).body as { name: string }[]).map((r) => r.name).sort();
    assert.deepEqual(await names(WORK), ['legacy', 'shop']);
    assert.deepEqual(await names(HOME), ['diary', 'legacy']);
    assert.deepEqual(await names(), ['diary', 'legacy', 'shop'], 'with no workspace asked for, everything is listed');
  });

  it('the same folder can be added to two workspaces, but not twice to one', async () => {
    const path = join(dir, 'shared');
    assert.equal((await api('POST', '/api/v1/dev/repos', { name: 'shared', path, workspaceId: WORK })).status, 201);
    assert.equal((await api('POST', '/api/v1/dev/repos', { name: 'shared', path, workspaceId: HOME })).status, 201);
    const again = await api('POST', '/api/v1/dev/repos', { name: 'shared', path, workspaceId: WORK });
    assert.equal(again.status, 400);
    assert.match(again.body.error.message, /already added/);
  });

  it('an older repository can be moved into one workspace, or opened up to all again', async () => {
    const moved = await api('POST', '/api/v1/dev/repos/old-1/workspace', { workspaceId: HOME });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.workspaceId, HOME);
    const inWork = ((await api('GET', `/api/v1/dev/repos?workspaceId=${WORK}`)).body as { id: string }[]).map((r) => r.id);
    assert.ok(!inWork.includes('old-1'), 'no longer in the other workspace');
    const open = await api('POST', '/api/v1/dev/repos/old-1/workspace', { workspaceId: null });
    assert.equal(open.body.workspaceId, undefined);
  });

  it('a workspace id that is not a plain id is refused, and so is a repository that is not there', async () => {
    assert.equal((await api('POST', '/api/v1/dev/repos/old-1/workspace', { workspaceId: '../x' })).status, 400);
    assert.equal((await api('POST', '/api/v1/dev/repos/nope/workspace', { workspaceId: HOME })).status, 404);
    const ignored = await api('POST', '/api/v1/dev/repos', { name: 'odd', path: join(dir, 'odd'), workspaceId: '<script>' });
    assert.equal(ignored.body.workspaceId, undefined, 'a bad id is not stored');
  });
});
