/** Backup endpoints over HTTP with a stand-in manager (no Docker needed). */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';
import type { BackupManager } from '../src/backup-wiring.ts';

const TOKEN = 'test-token';
let settings: { destination?: string; automatic: boolean; lastVerifiedAt?: string } = { automatic: true };
const fake = {
  settings: async () => settings,
  save: async (p: Partial<typeof settings>) => (settings = { ...settings, ...p }),
  service: { list: async () => (settings.destination ? [{ name: 'jarvis-20261121-100000.jbk', at: '2026-11-21T10:00:00.000Z', bytes: 1234 }] : []) },
  backUp: async () => { if (!settings.destination) throw new Error('Choose a backup folder first.'); return { name: 'jarvis-20261121-100000.jbk', at: 'x', bytes: 1234, pruned: [] }; },
  verifyNewest: async () => ({ name: 'jarvis-20261121-100000.jbk', tables: 12, blobs: 0 }),
  recoveryKey: async () => Buffer.alloc(32, 0xab),
} as unknown as BackupManager;

let server: Server;
let base: string;
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const services: Services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, backup: fake };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server?.close(); });

describe('backup API', () => {
  it('needs a folder first, then backs up, lists and restore-tests', async () => {
    assert.equal((await api('GET', '/api/v1/backup')).body.backups.length, 0);
    assert.equal((await api('POST', '/api/v1/backup/run')).status, 500, 'no folder yet is reported, not hidden');
    assert.equal((await api('PUT', '/api/v1/backup/settings', { destination: '  ' })).status, 400);
    assert.equal((await api('PUT', '/api/v1/backup/settings', { destination: 'E:\\backups' })).body.destination, 'E:\\backups');
    assert.equal((await api('POST', '/api/v1/backup/run')).body.bytes, 1234);
    assert.equal((await api('GET', '/api/v1/backup')).body.backups.length, 1);
    assert.equal((await api('POST', '/api/v1/backup/verify', {})).body.tables, 12);
  });

  it('shows the recovery key only from its own endpoint, in groups of eight', async () => {
    assert.ok(!JSON.stringify((await api('GET', '/api/v1/backup')).body).includes('abababab'));
    assert.equal((await api('GET', '/api/v1/backup/recovery-key')).body.key, Array(8).fill('abababab').join('-'));
  });
});
