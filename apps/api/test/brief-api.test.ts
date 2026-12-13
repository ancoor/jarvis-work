/** Morning brief: each section reports on its own; one missing piece does not break the rest. */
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
  list: async (_u, f) => rows.filter((t) => (!f.workspaceId || t.workspaceId === f.workspaceId || (!!f.orUnassigned && t.workspaceId === undefined)) && (!f.status || t.status === f.status) && (f.confirmed === undefined || t.confirmed === f.confirmed) && (!f.dueBefore || (t.dueAt !== undefined && t.dueAt <= f.dueBefore))),
  get: async (_u, id) => rows.find((t) => t.id === id),
  insert: async (_u, t) => { const id = `t${rows.length + 1}`; rows.push({ ...t, id, createdAt: 'x' }); return id; },
  update: async () => true,
  remove: async () => true,
};

let server: Server;
let base: string;
const get = async (path: string) => (await fetch(base + path, { headers: { authorization: `Bearer ${TOKEN}` } })).json() as Promise<any>;

before(async () => {
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const tasks = new TaskService(repo);
  const services: Services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, tasks };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await fetch(base + '/api/v1/setup', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ displayName: 'Owner', timeZone: 'UTC' }) });
  await tasks.create('x', { title: 'Overdue thing', dueAt: new Date(Date.now() - 3600_000).toISOString() });
});
after(() => { server?.close(); });

describe('brief', () => {
  it('shows tasks and says which other sections are unavailable', async () => {
    const b = await get('/api/v1/brief');
    assert.equal(b.tasks.status, 'ok');
    assert.deepEqual(b.tasks.data.overdue.map((t: Task) => t.title), ['Overdue thing']);
    assert.equal(b.approvals.status, 'ok');
    assert.equal(b.approvals.data, 0);
    // Blocks a feature plug-in adds (features.list.ts) fail on their own: with no database behind them they say so.
    for (const key of Object.keys(b).filter((k) => !['generatedAt', 'tasks', 'approvals'].includes(k))) assert.equal(b[key].status, 'unavailable', key);
    assert.equal(b.calendar, undefined, 'the calendar is served by its own endpoint');
  });
});

describe('brief by workspace', () => {
  it('shows a Work workspace only its own tasks, and a personal one its own plus hand-made ones', async () => {
    const post = async (path: string, body: unknown) => (await fetch(base + path, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
    const work = await post('/api/v1/workspaces', { name: 'Acme', type: 'company' });
    const home = await post('/api/v1/workspaces', { name: 'Home', type: 'personal' });
    const late = new Date(Date.now() - 3600_000).toISOString();
    await post('/api/v1/tasks', { title: 'Work only', dueAt: late, workspaceId: work.id });
    await post('/api/v1/tasks', { title: 'Home only', dueAt: late, workspaceId: home.id });
    const titles = async (id: string) => ((await get(`/api/v1/brief?workspaceId=${id}`)).tasks.data.overdue as Task[]).map((t) => t.title).sort();
    assert.deepEqual(await titles(work.id), ['Work only']);
    assert.deepEqual(await titles(home.id), ['Home only', 'Overdue thing']);
    const listed = async (id: string) => ((await get(`/api/v1/tasks?workspaceId=${id}`)) as Task[]).map((t) => t.title).sort();
    assert.deepEqual(await listed(work.id), ['Work only']);
    assert.deepEqual(await listed(home.id), ['Home only', 'Overdue thing']);
  });
});

describe('due counts by workspace', () => {
  it('says how many tasks are due in each workspace, so one workspace can point at the others', async () => {
    const list = (await get('/api/v1/workspaces')) as { id: string; name: string }[];
    const work = list.find((w) => w.name === 'Acme')!.id;
    const home = list.find((w) => w.name === 'Home')!.id;
    const counts = (await get('/api/v1/tasks/due-counts')).counts as Record<string, number>;
    assert.equal(counts[work], 1, 'one overdue task was filed under Work');
    assert.equal(counts[home], 2, 'Home has its own and the hand-made one with no workspace');
    const summary = (await get('/api/v1/tasks/due-counts')).summary as Record<string, { open: number; drafts: number; due: number }>;
    assert.deepEqual(Object.keys(summary).sort(), [home, work].sort(), 'a summary for every workspace');
    assert.ok(summary[work]!.open >= 1 && summary[work]!.due >= 1 && summary[work]!.drafts === 0);
  });
});
