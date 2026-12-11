/** Notification endpoints: every list, count and mark-all is for one workspace (its own notices plus the ones for none). */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { DEFAULT_QUIET, NotificationService, type NewNotice, type Notice, type NoticeRepo } from '@jarvis/notifications';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { ownerId } from '../src/routes/settings.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
const W1 = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';

function memoryRepo(): NoticeRepo {
  const rows: Notice[] = [];
  const vis = (r: Notice, ws: string) => !r.workspaceId || r.workspaceId === ws;
  return {
    insert: async (_u, n: NewNotice) => { const { dedupeKey: _k, silent, ...rest } = n; const x = { ...rest, id: `n${rows.length + 1}`, silent: !!silent, createdAt: 'now' }; rows.push(x); return x; },
    list: async (_u, ws, limit) => rows.filter((r) => vis(r, ws)).slice(0, limit),
    unreadCount: async (_u, ws) => rows.filter((r) => vis(r, ws) && !r.readAt).length,
    markRead: async (_u, ids, ws) => { for (const r of rows) if (ids === 'all' ? vis(r, ws) : ids.includes(r.id)) r.readAt = 'now'; },
    remove: async () => {},
    prune: async () => 0,
  };
}

let server: Server;
let base: string;
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const notifications = new NotificationService({ repo: memoryRepo(), quiet: async () => DEFAULT_QUIET, timeZone: async () => 'UTC' });
  const services: Services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, notifications };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
  const u = await ownerId(services);
  await notifications.notify(u, { kind: 'task_drafts', title: 'Work drafts', dedupeKey: 'a', workspaceId: W2 });
  await notifications.notify(u, { kind: 'task_due', title: 'Personal due', dedupeKey: 'b', workspaceId: W1 });
  await notifications.notify(u, { kind: 'backup_problem', title: 'Backup', dedupeKey: 'c' });
});
after(() => server.close());

describe('notification endpoints', () => {
  it('needs a workspace for the list, the count and mark-all-read', async () => {
    assert.equal((await api('GET', '/api/v1/notifications')).status, 400);
    assert.equal((await api('GET', '/api/v1/notifications/unread')).status, 400);
    assert.equal((await api('GET', '/api/v1/notifications?workspaceId=nope')).status, 400);
    assert.equal((await api('POST', '/api/v1/notifications/read', { ids: 'all' })).status, 400);
  });

  it('shows a workspace its own notices and the shared ones, and marks only those read', async () => {
    const personal = await api('GET', `/api/v1/notifications?workspaceId=${W1}`);
    assert.deepEqual(personal.body.items.map((n: Notice) => n.title).sort(), ['Backup', 'Personal due']);
    assert.equal(personal.body.unread, 2);
    assert.equal((await api('GET', `/api/v1/notifications/unread?workspaceId=${W2}`)).body.unread, 2);
    await api('POST', '/api/v1/notifications/read', { ids: 'all', workspaceId: W1 });
    assert.equal((await api('GET', `/api/v1/notifications/unread?workspaceId=${W1}`)).body.unread, 0);
    assert.equal((await api('GET', `/api/v1/notifications/unread?workspaceId=${W2}`)).body.unread, 1, 'Work still has its own unread notice');
  });
});
