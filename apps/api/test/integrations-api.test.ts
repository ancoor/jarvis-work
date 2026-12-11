/** Integration account endpoints over HTTP, with an in-memory repo. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { AccountService } from '@jarvis/tool-gateway';
import type { AccountPatch, AccountRepo, IntegrationAccount } from '@jarvis/tool-gateway';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
const rows: IntegrationAccount[] = [];
const repo: AccountRepo = {
  list: async () => rows.map((r) => ({ ...r })),
  insert: async (_u, a) => { const id = `a${rows.length + 1}`; rows.push({ ...a, id }); return id; },
  update: async (_u, id, p: AccountPatch) => {
    const r = rows.find((x) => x.id === id);
    if (!r) return false;
    const { workspaceIds, ...rest } = p;
    Object.assign(r, rest);
    if (workspaceIds === null) delete r.workspaceIds;
    else if (workspaceIds) r.workspaceIds = workspaceIds;
    return true;
  },
  remove: async (_u, id) => { const i = rows.findIndex((x) => x.id === id); if (i < 0) return false; rows.splice(i, 1); return true; },
};

let server: Server;
let base: string;
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, text, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const services: Services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, accounts: new AccountService(repo) };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
});
after(() => server.close());

describe('integration accounts', () => {
  it('lists the apps you can connect', async () => {
    const r = await api('GET', '/api/v1/integrations/apps');
    assert.ok(r.body.some((a: { id: string }) => a.id === 'gmail') && r.body.some((a: { id: string }) => a.id === 'slack'));
  });

  it('connects a work and a personal Gmail, lists them, edits and removes', async () => {
    const w = await api('POST', '/api/v1/integrations/accounts', { app: 'gmail', label: 'Work Gmail', kind: 'work' });
    assert.equal(w.status, 201);
    await api('POST', '/api/v1/integrations/accounts', { app: 'gmail', label: 'Home Gmail', kind: 'personal' });
    const list = await api('GET', '/api/v1/integrations/accounts');
    assert.equal(list.body.length, 2);
    assert.deepEqual(list.body.map((a: IntegrationAccount) => a.kind).sort(), ['personal', 'work']);

    assert.equal((await api('PATCH', `/api/v1/integrations/accounts/${w.body.id}`, { label: 'Acme Gmail', enabled: false })).status, 200);
    assert.equal((await api('GET', '/api/v1/integrations/accounts')).body.find((a: IntegrationAccount) => a.id === w.body.id).label, 'Acme Gmail');
    assert.equal((await api('DELETE', `/api/v1/integrations/accounts/${w.body.id}`)).status, 200);
    assert.equal((await api('GET', '/api/v1/integrations/accounts')).body.length, 1);
  });

  it('rejects a bad app, a duplicate name and an unknown id with clear statuses', async () => {
    assert.equal((await api('POST', '/api/v1/integrations/accounts', { app: 'myspace', label: 'x', kind: 'work' })).status, 400);
    assert.equal((await api('POST', '/api/v1/integrations/accounts', { app: 'gmail', label: 'home gmail', kind: 'work' })).status, 409);
    assert.equal((await api('PATCH', '/api/v1/integrations/accounts/nope', { enabled: true })).status, 404);
    assert.equal((await api('DELETE', '/api/v1/integrations/accounts/nope')).status, 404);
  });
});
