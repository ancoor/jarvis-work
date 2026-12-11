/** The calendar day endpoint: each workspace sees only the calendars it may use, events come back structured, one calendar's failure does not hide the others. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
const asked: { accountId?: string; from?: unknown; to?: unknown; max?: unknown; workspace: string }[] = [];
const standup = { id: 'e1', title: 'Standup', start: '2026-11-23T10:00:00Z', end: '2026-11-23T10:15:00Z', allDay: false, attendees: 3 };

const accounts = [
  { id: 'w-cal', app: 'google-calendar', label: 'Acme Calendar', kind: 'work', enabled: true, status: 'connected' },
  { id: 'p-cal', app: 'google-calendar', label: 'Home Calendar', kind: 'personal', enabled: true, status: 'connected' },
  { id: 'off', app: 'google-calendar', label: 'Disabled', kind: 'work', enabled: false, status: 'connected' },
  { id: 'gm', app: 'gmail', label: 'Mail', kind: 'work', enabled: true, status: 'connected' },
];
const gateway = {
  pendingApprovals: () => [],
  execute: async (i: { accountId?: string; workspace: { id: string }; args: Record<string, unknown> }) => {
    asked.push({ ...(i.accountId ? { accountId: i.accountId } : {}), from: i.args['from'], to: i.args['to'], max: i.args['maxResults'], workspace: i.workspace.id });
    if (i.accountId === 'p-cal') return { kind: 'error', message: 'Google Calendar refused the request (403).' };
    return { kind: 'ok', content: 'text', data: { events: [standup] }, trust: 'untrusted', source: 'x' };
  },
};

let server: Server;
let base: string;
let work = '';
let home = '';
async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, gateway, accounts: { list: async () => accounts } } as unknown as Services;
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await call('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
  home = (await call('POST', '/api/v1/workspaces', { name: 'Home', type: 'personal' })).body.id;
  work = (await call('POST', '/api/v1/workspaces', { name: 'Acme', type: 'company' })).body.id;
});
after(() => { server?.close(); });

const day = (ws: string, extra = '') => `/api/v1/calendar/day?from=2026-11-23T00:00:00.000Z&to=2026-11-24T00:00:00.000Z&workspaceId=${ws}${extra}`;

describe('calendar day', () => {
  it('a Work workspace gets only the work calendar and a personal one only the personal calendar; events come back structured and the range is passed on', async () => {
    asked.length = 0;
    const w = await call('GET', day(work));
    assert.equal(w.status, 200);
    assert.deepEqual(w.body.accounts.map((a: { id: string }) => a.id), ['w-cal'], 'not the personal calendar, not a disabled one, not Gmail');
    assert.deepEqual(w.body.accounts[0].events, [standup]);
    assert.equal(w.body.connected, true);
    assert.deepEqual([asked[0]!.accountId, asked[0]!.from, asked[0]!.to, asked[0]!.max, asked[0]!.workspace], ['w-cal', '2026-11-23T00:00:00.000Z', '2026-11-24T00:00:00.000Z', 80, work]);
    const h = await call('GET', day(home));
    assert.deepEqual(h.body.accounts.map((a: { id: string }) => a.id), ['p-cal']);
  });

  it('one calendar failing is reported on that calendar and does not hide the others', async () => {
    const h = await call('GET', day(home));
    assert.equal(h.status, 200);
    assert.deepEqual([h.body.accounts[0].events, h.body.accounts[0].error], [[], 'Google Calendar refused the request (403).']);
  });

  it('asks for a sensible range: both ends, the end after the start, at most four days', async () => {
    assert.equal((await call('GET', '/api/v1/calendar/day?from=nope&to=2026-11-24T00:00:00Z')).status, 400);
    assert.equal((await call('GET', '/api/v1/calendar/day?from=2026-11-24T00:00:00Z&to=2026-11-23T00:00:00Z')).status, 400);
    assert.equal((await call('GET', '/api/v1/calendar/day?from=2026-11-01T00:00:00Z&to=2026-11-20T00:00:00Z')).status, 400);
    assert.equal((await call('GET', '/api/v1/calendar/day?from=2026-11-23T00:00:00Z&to=2026-11-24T00:00:00Z&workspaceId=missing')).status, 404);
  });
});
