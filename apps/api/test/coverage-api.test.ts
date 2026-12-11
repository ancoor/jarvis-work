/**
 * P3-02 Capability coverage API. GET /ai/coverage reports, for the owner's
 * current mode, which features are available / gated / disabled, computed from
 * the models of the connections eligible in that mode.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
let store: MemoryStore;
let server: Server;
let base: string;

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  store = new MemoryStore();
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const services: Services = { store, router, adapters: { create: () => { throw new Error('unused'); } }, environment: { online: true, voiceReady: false } };
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
});

after(() => server.close());

function status(features: Array<{ id: string; status: string }>, id: string) {
  return features.find((f) => f.id === id)!.status;
}

describe('GET /ai/coverage', () => {
  it('in Free Mode with a capable free connection, most features are available', async () => {
    await store.updateAiSettings('u', { globalMode: 'free' });
    await store.createConnection('u', { providerId: 'gemini', label: 'Gemini Free', connectionType: 'api', locality: 'cloud_provider', billing: 'free' });
    const conns = await store.connections();
    await store.replaceModels('u', conns[0]!.id, [{ modelId: 'gemini-2.5-flash', capabilities: ['text', 'streaming', 'tool_calling', 'structured_output', 'reasoning', 'vision', 'embeddings'], contextWindow: 1_000_000 }]);

    const r = await api('GET', '/api/v1/ai/coverage');
    assert.equal(r.status, 200);
    assert.equal(r.body.mode, 'free');
    assert.equal(r.body.total, r.body.features.length);
    assert.ok(r.body.available >= 10);
    assert.equal(status(r.body.features, 'chat'), 'available');
    assert.equal(status(r.body.features, 'image_understanding'), 'available');
    // No voice stack configured.
    assert.equal(status(r.body.features, 'voice'), 'disabled');
    // cloud voice needs the paid realtime option; in free it's disabled too (needs online+paid path, modelled as cloud-capable).
  });

  it('switching to Local Mode with no local connection gates the local features rather than routing to the cloud', async () => {
    await store.updateAiSettings('u', { globalMode: 'local' });
    const r = await api('GET', '/api/v1/ai/coverage');
    assert.equal(r.body.mode, 'local');
    // The free cloud connection is not eligible in Local Mode → chat gated, not available.
    assert.equal(status(r.body.features, 'chat'), 'gated');
    // Cloud voice is disabled in Local Mode by definition.
    assert.equal(status(r.body.features, 'cloud_voice'), 'disabled');
    const cloudVoice = r.body.features.find((f: { id: string }) => f.id === 'cloud_voice');
    assert.doesNotMatch(cloudVoice.reason, /will use the cloud|sent to the cloud/i);
  });
});

describe('GET /ai/coverage with a live voice probe', () => {
  it('reports voice from the probe, overriding the static environment flag', async () => {
    const services2: Services = {
      store, router: new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } }),
      adapters: { create: () => { throw new Error('unused'); } },
      environment: { online: true, voiceReady: false },
      voiceProbe: async () => true,
    };
    const app2 = new App({ token: TOKEN, publicPaths: ['/api/v1/health'], log: () => {} });
    registerRoutes(app2, services2);
    const s2 = await app2.listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${(s2.address() as { port: number }).port}/api/v1/ai/coverage`, { headers: { authorization: `Bearer ${TOKEN}` } });
      const body = await res.json() as { features: Array<{ id: string; status: string }> };
      assert.equal(status(body.features, 'voice'), 'available');
    } finally {
      s2.closeAllConnections();
      s2.close();
    }
  });
});
