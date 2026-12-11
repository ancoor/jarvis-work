/**
 * The one active model on REAL PostgreSQL (docs/architecture/active-model.md): migration 0030 applies to a database that has old
 * locked chats and rolls back cleanly, and the API (PgStore, real RLS, the real routes) keeps the choice, the markers and the
 * privacy rules. Provider calls are fake; everything else is real. Skipped unless JARVIS_TEST_DATABASE_URL is set; run with
 *   pnpm --filter @jarvis/api test:integration
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { Server } from 'node:http';
import type { GenerateRequest, GenerateResponse, ProviderAdapter, StreamEvent } from '@jarvis/contracts';
import { MemoryMasterKeyProvider } from '@jarvis/secrets';
import { Router } from '@jarvis/ai-provider-manager';
import { Database, UserRepository, applyMigrations } from '@jarvis/database';
import { MIGRATION_SETS } from '@jarvis/database/migration-sets';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { PgStore } from '../src/pg-store.ts';
import type { Services } from '../src/services.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const migrations = join(root, 'infrastructure', 'database', 'migrations');
const TOKEN = 'integration-token';

describe('active model on real Postgres', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let admin: InstanceType<typeof import('pg').Client>;
  let appPool: InstanceType<typeof import('pg').Pool>;
  let server: Server;
  let base: string;
  let owner: string;
  let ws: string;
  let localWs: string;
  const seeded: Record<string, string> = {};
  const used: string[] = [];
  const systems: string[] = [];
  let budgetAllows = true;

  const adapter = (providerId: string): ProviderAdapter => {
    const reply = (r: GenerateRequest): GenerateResponse => ({ text: `${providerId}:${r.modelId}`, toolCalls: [], stopReason: 'end_turn', modelId: r.modelId, usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } });
    return {
      providerId, supportedCapabilities: ['text', 'streaming'],
      async validateConnection() { return { ok: true, checkedAt: '' }; }, async listModels() { return []; },
      async generate(r) { used.push(`${providerId}:${r.modelId}`); systems.push(r.system ?? ''); return reply(r); },
      async *stream(r): AsyncIterable<StreamEvent> { used.push(`${providerId}:${r.modelId}`); systems.push(r.system ?? ''); const x = reply(r); yield { type: 'text_delta', text: x.text }; yield { type: 'done', response: x }; },
      classifyError() { return 'network_failure'; },
    };
  };

  async function api(method: string, path: string, body?: unknown) {
    const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  }
  async function chat(conversationId: string, body: Record<string, unknown>) {
    const res = await fetch(`${base}/api/v1/conversations/${conversationId}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await res.text()).split('\n\n').filter(Boolean).map((block) => ({ event: /^event: (.*)$/m.exec(block)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!) as Record<string, any> }));
  }
  const rows = async (sql: string, args: unknown[] = []) => (await admin.query(sql, args)).rows as Record<string, any>[];
  const newChat = async (w = ws) => (await api('POST', '/api/v1/conversations', { workspaceId: w })).body.id as string;

  before(async () => {
    const pg = await import('pg');
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');

    // A database as it was before this change: every migration but 0030 (and 0048, which builds on it), with old chats that were locked to a mode.
    const before30 = await mkdtemp(join(tmpdir(), 'jarvis-mig-'));
    for (const dir of MIGRATION_SETS) for (const f of await readdir(dir)) if (!f.startsWith('0030_') && !f.startsWith('0048_') && f.endsWith('.sql')) await cp(join(dir, f), join(before30, f));
    await applyMigrations(admin, before30);
    await rm(before30, { recursive: true, force: true });
    owner = await new UserRepository().createOwner(admin, { displayName: 'Owner' });
    ws = (await admin.query("INSERT INTO workspaces (user_id, name, type) VALUES ($1, 'Personal', 'personal') RETURNING id", [owner])).rows[0].id;
    const mk = async (key: string, lock: unknown, messages: number) => {
      const id = (await admin.query('INSERT INTO conversations (user_id, workspace_id, title, locked_session) VALUES ($1, $2, $3, $4) RETURNING id', [owner, ws, key, lock ? JSON.stringify(lock) : null])).rows[0].id as string;
      for (let i = 0; i < messages; i++) await admin.query("INSERT INTO conversation_messages (user_id, conversation_id, role, content) VALUES ($1, $2, $3, '[{\"type\":\"text\",\"text\":\"hi\"}]')", [owner, id, i % 2 === 0 ? 'user' : 'assistant']);
      seeded[key] = id;
    };
    await mk('old-local-with-messages', { mode: 'local' }, 2);
    await mk('old-local-empty', { mode: 'local' }, 0);
    await mk('old-paid', { mode: 'paid' }, 2);
    await mk('old-unlocked', null, 2);

    await applyMigrations(admin, MIGRATION_SETS); // 0030 on top of existing data

    await admin.query("DROP ROLE IF EXISTS jarvis_test_app; CREATE ROLE jarvis_test_app LOGIN PASSWORD 'test' IN ROLE jarvis_app;");
    const u = new URL(url!);
    u.username = 'jarvis_test_app';
    u.password = 'test';
    appPool = new pg.Pool({ connectionString: u.toString() });
    for (const [id, name, adapterName] of [['llamacpp', 'Local model', 'openai_compatible'], ['google-gemini', 'Gemini', 'gemini'], ['anthropic', 'Anthropic', 'anthropic']] as const) {
      await admin.query("INSERT INTO provider_catalog (provider_id, display_name, adapter, same_provider_account_fallback) VALUES ($1, $2, $3, 'prohibited') ON CONFLICT DO NOTHING", [id, name, adapterName]);
    }
  });

  after(async () => { server?.closeAllConnections(); server?.close(); await appPool?.end(); await admin?.end(); });

  describe('migration 0030', () => {
    it('turns old Local chats that have messages into Private chats and leaves every other chat following the active model', async () => {
      const r = await rows('SELECT title, local_only FROM conversations ORDER BY title');
      assert.deepEqual(r.map((x) => [x.title, x.local_only]), [['old-local-empty', false], ['old-local-with-messages', true], ['old-paid', false], ['old-unlocked', false]]);
    });

    it('adds the active-model columns with safe defaults: nothing changes for the owner on day one', async () => {
      const s = (await rows('SELECT global_mode, active_connection_id, active_model_id, active_rev FROM ai_settings WHERE user_id = $1', [owner]))[0]!;
      assert.equal(s.active_connection_id, null);
      assert.equal(s.active_model_id, null);
      assert.equal(s.active_rev, 0);
      const m = await rows("SELECT column_name FROM information_schema.columns WHERE table_name = 'conversation_messages' AND column_name IN ('kind', 'model_id', 'connection_id', 'meta') ORDER BY 1");
      assert.deepEqual(m.map((x) => x.column_name), ['connection_id', 'kind', 'meta', 'model_id']);
    });

    it('only knows the two marker kinds', async () => {
      await assert.rejects(admin.query("INSERT INTO conversation_messages (user_id, conversation_id, role, content, kind) VALUES ($1, $2, 'system', '[]', 'bogus')", [owner, seeded['old-paid']]), /check|violates/i);
    });

    it('rolls back cleanly and applies again', async () => {
      await admin.query(await readFile(join(migrations, 'core', '0030_active_model.down.sql'), 'utf8'));
      await admin.query('DELETE FROM schema_migrations WHERE version = 30');
      const gone = await rows("SELECT column_name FROM information_schema.columns WHERE (table_name = 'conversations' AND column_name = 'local_only') OR (table_name = 'ai_settings' AND column_name LIKE 'active_%') OR (table_name = 'conversation_messages' AND column_name IN ('kind', 'model_id', 'connection_id', 'meta'))");
      assert.deepEqual(gone, []);
      assert.deepEqual(await applyMigrations(admin, migrations), [30]);
      assert.equal((await rows('SELECT count(*)::int AS n FROM conversations WHERE local_only'))[0]!.n, 1, 'the data step ran again on the same old chats');
    });
  });

  describe('the API on the real database', () => {
    before(async () => {
      const db = new Database(appPool);
      const store = new PgStore(db, new MemoryMasterKeyProvider(randomBytes(32)));
      const router = new Router({
        adapterFor: async (c) => adapter(c.providerId), recorder: { record: () => {} }, sleep: async () => {},
        budget: { check: async () => (budgetAllows ? { allow: true } : { allow: false, reason: 'monthly_budget_exhausted' }) },
      });
      const services: Services = { store, router, adapters: { create: () => { throw new Error('unused'); } } };
      const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'], log: () => {} });
      registerRoutes(app, services);
      server = await app.listen(0);
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      localWs = (await api('POST', '/api/v1/workspaces', { name: 'Private notes', type: 'custom', localOnly: true })).body.id;

      const add = async (key: string, providerId: string, billing: string, local: boolean, models: { id: string; window: number }[]) => {
        const r = await api('POST', '/api/v1/providers/connections', { providerId, label: key, connectionType: local ? 'local_endpoint' : 'api', locality: local ? 'local_machine' : 'cloud_provider', billing, ...(local ? {} : { apiKey: `k-${key}` }) });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        seeded[key] = r.body.id;
        await store.replaceModels(owner, r.body.id, models.map((m) => ({ modelId: m.id, capabilities: ['text', 'streaming'] as never, contextWindow: m.window })));
      };
      await add('Ollama', 'llamacpp', 'self_hosted', true, [{ id: 'qwen3:4b-instruct', window: 4096 }, { id: 'gemma-3-4b-it', window: 8192 }]);
      await add('ChatGPT', 'google-gemini', 'free', false, [{ id: 'gpt-5-mini', window: 128_000 }]);
      await add('Claude', 'anthropic', 'paid', false, [{ id: 'claude-sonnet-5', window: 200_000 }]);
    });

    it('keeps the choice in the database, bumps the revision and writes an audit row', async () => {
      const r1 = await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: seeded['ChatGPT'], modelId: 'gpt-5-mini' } });
      assert.equal(r1.status, 200, JSON.stringify(r1.body));
      const row = (await rows('SELECT global_mode, active_connection_id, active_model_id, active_rev FROM ai_settings WHERE user_id = $1', [owner]))[0]!;
      assert.deepEqual([row.global_mode, row.active_connection_id, row.active_model_id, row.active_rev], ['free', seeded['ChatGPT'], 'gpt-5-mini', 1]);
      const g = (await api('GET', `/api/v1/ai/active?workspaceId=${ws}`)).body;
      assert.equal(g.label, 'GPT-5 Mini');
      assert.equal(g.rev, 1);
      assert.equal(g.state, 'ok');
      assert.ok((await rows("SELECT 1 FROM audit_logs WHERE action = 'ai_active.update'")).length >= 1);
    });

    it('refuses a model from the wrong kind or that is not offered (409) and the legacy PATCH clears the model', async () => {
      assert.equal((await api('PUT', '/api/v1/ai/active', { mode: 'local', pin: { connectionId: seeded['ChatGPT'], modelId: 'gpt-5-mini' } })).status, 409);
      assert.equal((await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: seeded['ChatGPT'], modelId: 'nope' } })).status, 409);
      assert.equal((await api('PATCH', '/api/v1/ai/settings', { globalMode: 'free' })).status, 200);
      const row = (await rows('SELECT active_connection_id, active_model_id, active_rev FROM ai_settings WHERE user_id = $1', [owner]))[0]!;
      assert.equal(row.active_connection_id, null);
      assert.equal(row.active_model_id, null);
      assert.equal(row.active_rev, 2);
    });

    it('a chat follows the choice; a switch writes exactly one marker and model ids on the answers; the next message writes none', async () => {
      await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: seeded['ChatGPT'], modelId: 'gpt-5-mini' } });
      const c = await newChat();
      used.length = 0;
      await chat(c, { text: 'one' });
      assert.deepEqual(used, ['google-gemini:gpt-5-mini']);
      await api('PUT', '/api/v1/ai/active', { mode: 'local', pin: { connectionId: seeded['Ollama'], modelId: 'gemma-3-4b-it' } });
      used.length = 0;
      systems.length = 0;
      const second = await chat(c, { text: 'two' });
      assert.deepEqual(used, ['llamacpp:gemma-3-4b-it']);
      assert.ok(second.some((e) => e.event === 'switched'));
      assert.match(systems[0]!, /different assistant model/);
      await chat(c, { text: 'three' });
      assert.ok(!/different assistant model/.test(systems.at(-1)!));
      const log = await rows('SELECT role, kind, model_id, meta FROM conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id', [c]);
      assert.deepEqual(log.map((x) => `${x.role}${x.kind ? `:${x.kind}` : ''}${x.model_id ? `@${x.model_id}` : ''}`), [
        'user', 'assistant@gpt-5-mini', 'user', 'system:model_changed', 'assistant@gemma-3-4b-it', 'user', 'assistant@gemma-3-4b-it',
      ]);
      assert.equal(log[3]!.meta.toLabel, 'Gemma 3 4B');
      // Reading them back over the API keeps the markers out of nothing and in place.
      const back = (await api('GET', `/api/v1/conversations/${c}/messages`)).body as { kind?: string }[];
      assert.equal(back.filter((m) => m.kind === 'model_changed').length, 1);
    });

    it('an old chat that was before model tracking (no model on its answers) gets no false switch', async () => {
      await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: seeded['ChatGPT'], modelId: 'gpt-5-mini' } });
      systems.length = 0;
      const events = await chat(seeded['old-unlocked']!, { text: 'carry on' });
      assert.ok(!events.some((e) => e.event === 'switched'));
      assert.ok(!/different assistant model/.test(systems[0]!));
      assert.equal((await rows("SELECT count(*)::int AS n FROM conversation_messages WHERE conversation_id = $1 AND kind IS NOT NULL", [seeded['old-unlocked']]))[0]!.n, 0);
    });

    it('a local-only workspace reports it, sends nothing to the cloud, and its chats are Private', async () => {
      await api('PUT', '/api/v1/ai/active', { mode: 'paid', pin: { connectionId: seeded['Claude'], modelId: 'claude-sonnet-5' } });
      const a = (await api('GET', `/api/v1/ai/active?workspaceId=${localWs}`)).body;
      assert.equal(a.effective.here, 'local_only');
      assert.equal(a.effective.note, 'Using your local model here');
      const c = await newChat(localWs);
      assert.equal((await rows('SELECT local_only FROM conversations WHERE id = $1', [c]))[0]!.local_only, true);
      used.length = 0;
      await chat(c, { text: 'secret' });
      assert.ok(used.length > 0 && used.every((u) => u.startsWith('llamacpp:')), used.join(', '));
    });

    it('the old Local chat stays Private, uses the local model whatever is chosen, and "allow cloud" is explicit and audited', async () => {
      const id = seeded['old-local-with-messages']!;
      assert.equal((await api('GET', `/api/v1/conversations/${id}`)).body.privateChat, true);
      used.length = 0;
      await chat(id, { text: 'still private' });
      assert.ok(used.every((u) => u.startsWith('llamacpp:')), used.join(', '));
      assert.equal((await api('POST', `/api/v1/conversations/${id}/allow-cloud`)).status, 200);
      assert.equal((await rows('SELECT local_only FROM conversations WHERE id = $1', [id]))[0]!.local_only, false);
      assert.ok((await rows("SELECT 1 FROM audit_logs WHERE action = 'conversation.allow_cloud' AND resource_id = $1", [id])).length === 1);
      used.length = 0;
      await chat(id, { text: 'now cloud is allowed' });
      assert.deepEqual(used, ['anthropic:claude-sonnet-5']);
    });

    it('a spending limit pauses a paid choice with a way out and sends nothing', async () => {
      budgetAllows = false;
      try {
        assert.equal((await api('GET', `/api/v1/ai/active?workspaceId=${ws}`)).body.state, 'budget_paused');
        used.length = 0;
        const pause = (await chat(await newChat(), { text: 'costly' })).find((e) => e.event === 'pause')!;
        assert.equal(pause.data['reason'], 'budget_exhausted');
        assert.ok((pause.data['options'] as string[]).includes('switch_task_to_free'));
        assert.deepEqual(used, []);
      } finally { budgetAllows = true; }
    });

    it('deleting the chosen connection leaves the choice missing (the column is cleared by the database) and chats still answer', async () => {
      await api('PUT', '/api/v1/ai/active', { mode: 'free', pin: { connectionId: seeded['ChatGPT'], modelId: 'gpt-5-mini' } });
      await api('DELETE', `/api/v1/providers/connections/${seeded['ChatGPT']}`);
      const row = (await rows('SELECT active_connection_id, active_model_id FROM ai_settings WHERE user_id = $1', [owner]))[0]!;
      assert.equal(row.active_connection_id, null);
      assert.equal(row.active_model_id, 'gpt-5-mini');
      assert.equal((await api('GET', '/api/v1/ai/active')).body.state, 'missing');
    });
  });
});
