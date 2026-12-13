/** Connecting repositories over HTTP with real git in temp folders (no network). */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { exec } from '@jarvis/dev-workforce';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { DevRepoRegistry } from '../src/dev-repos.ts';
import { cloneRepo } from '../src/dev-github.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
let server: Server;
let base: string;
let dir: string;
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}
async function makeRepo(name: string, origin?: string): Promise<string> {
  const p = join(dir, name);
  await exec('git', ['init', '-b', 'main', p], { timeoutMs: 30_000 });
  if (origin) await exec('git', ['remote', 'add', 'origin', origin], { cwd: p, timeoutMs: 15_000 });
  return p;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jrepos-'));
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, devRepos: new DevRepoRegistry(dir) } as unknown as Services;
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
});
after(() => { server?.close(); });

describe('repositories', () => {
  it('a local folder is added on its own, and its GitHub home is noticed from its origin; each repository is its own entry', async () => {
    const a = await makeRepo('shop', 'git@github.com:acme/shop.git');
    const b = await makeRepo('tools');
    const ra = await api('POST', '/api/v1/dev/repos', { name: 'shop', path: a, checks: ['pnpm test'] });
    assert.equal(ra.status, 201);
    assert.deepEqual(ra.body.github, { owner: 'acme', repo: 'shop' });
    const rb = await api('POST', '/api/v1/dev/repos', { name: 'tools', path: b });
    assert.equal(rb.body.github, undefined, 'no GitHub origin, so none is claimed');
    assert.deepEqual((await api('GET', '/api/v1/dev/repos')).body.map((r: { name: string }) => r.name), ['shop', 'tools']);
    assert.equal((await api('POST', '/api/v1/dev/repos', { name: 'again', path: a })).status, 400, 'the same folder twice is refused');
    assert.equal((await api('DELETE', `/api/v1/dev/repos/${ra.body.id}`)).status, 204);
    assert.deepEqual((await api('GET', '/api/v1/dev/repos')).body.map((r: { name: string }) => r.name), ['tools']);
  });

  it('attaching a repository to a GitHub account needs that account to be connected, and says so', async () => {
    const p = await makeRepo('needs-account', 'https://github.com/acme/x.git');
    const r = await api('POST', '/api/v1/dev/repos', { path: p, github: { accountId: 'nope', fullName: 'acme/x' } });
    assert.equal(r.status, 400);
    assert.match(r.body.error?.message ?? JSON.stringify(r.body), /GitHub needs the database|not connected/i);
    assert.equal((await api('GET', '/api/v1/dev/github/repos?accountId=nope')).status, 503);
  });
});

describe('cloning', () => {
  it('refuses a folder that already has files, so it can never overwrite someone\'s work', async () => {
    const full = join(dir, 'full');
    await mkdir(full, { recursive: true });
    await writeFile(join(full, 'keep.txt'), 'mine');
    await assert.rejects(cloneRepo('https://github.com/acme/x.git', full, 'tok'), /not empty/);
  });

  it('a failed clone never prints the credentials', async () => {
    const target = join(dir, 'fresh');
    await assert.rejects(cloneRepo('file:///definitely/not/here.git', target, 'gho_SECRETTOKEN'), (e: Error) => /git clone failed/.test(e.message) && !e.message.includes('gho_SECRETTOKEN'));
  });
});
