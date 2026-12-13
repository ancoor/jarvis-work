/** Tool gateway endpoints over HTTP: execute through the policy, approve or deny, expiry. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { ToolGateway } from '@jarvis/tool-gateway';
import type { IntegrationAccount, ToolDef } from '@jarvis/tool-gateway';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
const tools: ToolDef[] = [
  { id: 'mail.read', app: 'mail', name: 'Read mail', level: 'read', external: true },
  { id: 'mail.send', app: 'mail', name: 'Send mail', level: 'high_impact', external: true, destinationArgs: ['to'] },
];
const account: IntegrationAccount = { id: 'acc1', app: 'mail', label: 'Home', kind: 'personal', enabled: true, status: 'connected' };
const sent: unknown[] = [];

let server: Server;
let base: string;
let workspaceId: string;
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, text, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const gateway = new ToolGateway({
    tools, accounts: async () => [account], audit: () => {}, approvalTtlMs: 60_000, rate: { capacity: 10, refillPerSecond: 1 },
    host: { call: async (tool, _a, args) => { sent.push([tool.id, args]); return { content: `${tool.id} done` }; } },
  });
  const services: Services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, gateway };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
  await api('POST', '/api/v1/workspaces', { name: 'Personal', type: 'personal' });
  workspaceId = (await api('GET', '/api/v1/workspaces')).body[0].id;
});
after(() => server.close());

describe('tool endpoints', () => {
  it('lists tools with their permission levels', async () => {
    const r = await api('GET', '/api/v1/tools');
    assert.deepEqual(r.body.map((t: ToolDef) => [t.id, t.level]), [['mail.read', 'read'], ['mail.send', 'high_impact']]);
  });

  it('runs a read and labels the output untrusted', async () => {
    const r = await api('POST', '/api/v1/tools/execute', { toolId: 'mail.read', workspaceId, args: { q: 'x' } });
    assert.equal(r.body.kind, 'ok');
    assert.equal(r.body.trust, 'untrusted');
  });

  it('holds a send for approval, then runs it once after an explicit yes', async () => {
    sent.length = 0;
    const r = await api('POST', '/api/v1/tools/execute', { toolId: 'mail.send', workspaceId, args: { to: 'a@b.c', body: 'hi' }, untrustedSources: ['email from stranger'] });
    assert.equal(r.body.kind, 'needs_approval');
    assert.deepEqual(r.body.prompt.untrustedSources, ['email from stranger']);
    assert.equal(sent.length, 0);

    const pending = await api('GET', '/api/v1/tools/approvals');
    assert.equal(pending.body.length, 1);
    assert.equal(pending.body[0].workspaceId, workspaceId, 'an approval knows the workspace it was asked in');
    assert.equal((await api('GET', `/api/v1/tools/approvals?workspaceId=${workspaceId}`)).body.length, 1);
    assert.equal((await api('GET', '/api/v1/tools/approvals?workspaceId=some-other-workspace')).body.length, 0, 'another workspace does not see it');
    const done = await api('POST', `/api/v1/tools/approvals/${r.body.approvalId}/resolve`, { approved: true });
    assert.equal(done.body.kind, 'ok');
    assert.equal(sent.length, 1);
    assert.equal((await api('POST', `/api/v1/tools/approvals/${r.body.approvalId}/resolve`, { approved: true })).body.kind, 'denied');
    assert.equal(sent.length, 1, 'single use');
  });

  it('a denied approval runs nothing; bad input is rejected', async () => {
    sent.length = 0;
    const r = await api('POST', '/api/v1/tools/execute', { toolId: 'mail.send', workspaceId, args: { to: 'a@b.c' } });
    assert.equal((await api('POST', `/api/v1/tools/approvals/${r.body.approvalId}/resolve`, { approved: false })).body.kind, 'denied');
    assert.equal(sent.length, 0);
    assert.equal((await api('POST', `/api/v1/tools/approvals/x/resolve`, { approved: 'yes' })).status, 400);
    assert.equal((await api('POST', '/api/v1/tools/execute', { toolId: 'mail.read', workspaceId: 'nope' })).status, 404);
  });
});
