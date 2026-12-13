/** Task endpoints over HTTP, with an in-memory repo. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { TaskService } from '@jarvis/tasks';
import type { Task, TaskRepo } from '@jarvis/tasks';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
const rows: Task[] = [];
const repo: TaskRepo = {
  list: async (_u, f) => rows.filter((t) => (!f.status || t.status === f.status) && (f.confirmed === undefined || t.confirmed === f.confirmed)).map((t) => ({ ...t })),
  get: async (_u, id) => rows.find((t) => t.id === id),
  insert: async (_u, t) => { const id = `t${rows.length + 1}`; rows.push({ ...t, id, createdAt: 'x' }); return id; },
  update: async (_u, id, p) => {
    const t = rows.find((x) => x.id === id) as unknown as Record<string, unknown> | undefined;
    if (!t) return false;
    for (const [k, v] of Object.entries(p)) { if (v === null || v === undefined) delete t[k]; else t[k] = v; }
    return true;
  },
  remove: async (_u, id) => { const i = rows.findIndex((x) => x.id === id); if (i < 0) return false; rows.splice(i, 1); return true; },
};

let server: Server;
let base: string;
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const services: Services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, tasks: new TaskService(repo) };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
});
after(() => { server?.close(); });

describe('tasks API', () => {
  it('creates, lists, completes, confirms and deletes', async () => {
    const t = await api('POST', '/api/v1/tasks', { title: 'Call Sam', priority: 'high' });
    assert.equal(t.status, 201);
    assert.equal((await api('POST', '/api/v1/tasks', { title: '' })).status, 400);
    assert.equal((await api('GET', '/api/v1/tasks?status=open')).body.length, 1);
    assert.equal((await api('PATCH', `/api/v1/tasks/${t.body.id}`, { title: 'Call Sam back' })).status, 200);
    assert.equal((await api('POST', `/api/v1/tasks/${t.body.id}/complete`)).body.status, 'done');
    assert.equal((await api('GET', '/api/v1/tasks?status=open')).body.length, 0);
    assert.equal((await api('POST', `/api/v1/tasks/${t.body.id}/reopen`)).status, 200);
    assert.equal((await api('POST', '/api/v1/tasks/nope/confirm')).status, 404);
    assert.equal((await api('GET', '/api/v1/tasks/due')).status, 200);
    assert.equal((await api('DELETE', `/api/v1/tasks/${t.body.id}`)).status, 200);
  });
});
