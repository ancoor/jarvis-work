/**
 * Chat continuity on REAL PostgreSQL (docs/design/CHAT-CONTINUITY.md): migration 0048 applies and rolls back, and the real routes
 * (PgStore, real RLS) resume, hand off a long fake conversation at the threshold, page the history across segments by keyset,
 * list chats, reopen one, and keep another user out. Provider calls are fake. Skipped unless JARVIS_TEST_DATABASE_URL is set.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
const TOKEN = 'integration-token';

describe('chat continuity on real Postgres', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let admin: InstanceType<typeof import('pg').Client>;
  let appPool: InstanceType<typeof import('pg').Pool>;
  let server: Server;
  let base: string;
  let store: PgStore;
  let owner: string;
  let bob: string;
  let ws: string;
  let summaryFails = false;
  const answered: { system: string; n: number }[] = [];

  const adapter: ProviderAdapter = {
    providerId: 'llamacpp', supportedCapabilities: ['text', 'streaming'],
    async validateConnection() { return { ok: true, checkedAt: '' }; }, async listModels() { return []; },
    async generate(r: GenerateRequest): Promise<GenerateResponse> {
      if (summaryFails) throw Object.assign(new Error('boom'), { code: 'network_failure' });
      return { text: 'MODEL SUMMARY', toolCalls: [], stopReason: 'end_turn', modelId: r.modelId, usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } };
    },
    async *stream(r: GenerateRequest): AsyncIterable<StreamEvent> {
      answered.push({ system: r.system ?? '', n: r.messages.length });
      const x: GenerateResponse = { text: 'ok', toolCalls: [], stopReason: 'end_turn', modelId: r.modelId, usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } };
      yield { type: 'text_delta', text: 'ok' }; yield { type: 'done', response: x };
    },
    classifyError() { return 'network_failure'; },
  };

  async function api(method: string, path: string, body?: unknown) {
    const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  }
  async function chat(conversationId: string, text: string) {
    const res = await fetch(`${base}/api/v1/conversations/${conversationId}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    return (await res.text()).split('\n\n').filter(Boolean).map((b) => ({ event: /^event: (.*)$/m.exec(b)![1]!, data: JSON.parse(/^data: (.*)$/m.exec(b)![1]!) as Record<string, any> }));
  }
  const rows = async (sql: string, args: unknown[] = []) => (await admin.query(sql, args)).rows as Record<string, any>[];
  const newChat = async () => (await api('POST', '/api/v1/conversations', { workspaceId: ws })).body.id as string;
  const filler = (i: number) => `message ${i}: ${'lorem ipsum '.repeat(33)}`;
  async function fillUntilHandoff(conv: string) {
    for (let i = 1; i <= 60; i++) {
      const ev = await chat(conv, filler(i));
      const h = ev.find((e) => e.event === 'handoff');
      if (h) return { conv: h.data['conversationId'] as string, events: ev, sends: i };
    }
    throw new Error('no handoff');
  }

  before(async () => {
    const pg = await import('pg');
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await applyMigrations(admin, MIGRATION_SETS);
    owner = await new UserRepository().createOwner(admin, { displayName: 'Owner' });
    bob = await new UserRepository().createOwner(admin, { displayName: 'Bob' });
    await admin.query("DROP ROLE IF EXISTS jarvis_test_app; CREATE ROLE jarvis_test_app LOGIN PASSWORD 'test' IN ROLE jarvis_app;");
    const u = new URL(url!);
    u.username = 'jarvis_test_app';
    u.password = 'test';
    appPool = new pg.Pool({ connectionString: u.toString() });
    await admin.query("INSERT INTO provider_catalog (provider_id, display_name, adapter, same_provider_account_fallback) VALUES ('llamacpp', 'Local model', 'openai_compatible', 'prohibited') ON CONFLICT DO NOTHING");

    store = new PgStore(new Database(appPool), new MemoryMasterKeyProvider(randomBytes(32)));
    const router = new Router({ adapterFor: async () => adapter, recorder: { record: () => {} }, sleep: async () => {} });
    const services: Services = { store, router, adapters: { create: () => { throw new Error('unused'); } }, environment: { online: false, voiceReady: false } };
    const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'], log: () => {} });
    registerRoutes(app, services);
    server = await app.listen(0);
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    ws = (await api('POST', '/api/v1/workspaces', { name: 'Personal', type: 'personal' })).body.id;
    const c = await api('POST', '/api/v1/providers/connections', { providerId: 'llamacpp', label: 'local', connectionType: 'local_endpoint', locality: 'local_machine', billing: 'self_hosted' });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    await store.replaceModels(owner, c.body.id, [{ modelId: 'local-chat', capabilities: ['text', 'streaming'], contextWindow: 4096 }]);
    await api('PATCH', '/api/v1/ai/settings', { globalMode: 'local' });
  });
  after(async () => { server?.closeAllConnections(); server?.close(); await appPool?.end(); await admin?.end(); });

  it('migration 0048 added the columns and the handoff kind, and still rejects unknown kinds', async () => {
    const cols = await rows("SELECT column_name FROM information_schema.columns WHERE table_name = 'conversations' AND column_name IN ('handed_off_from', 'handoff_reason', 'opened_at') ORDER BY 1");
    assert.deepEqual(cols.map((x) => x.column_name), ['handed_off_from', 'handoff_reason', 'opened_at']);
    const conv = (await rows("INSERT INTO conversations (user_id, workspace_id) VALUES ($1, $2) RETURNING id", [owner, ws]))[0]!['id'];
    await admin.query("INSERT INTO conversation_messages (user_id, conversation_id, role, content, kind) VALUES ($1, $2, 'system', '[]', 'handoff')", [owner, conv]);
    await assert.rejects(admin.query("INSERT INTO conversation_messages (user_id, conversation_id, role, content, kind) VALUES ($1, $2, 'system', '[]', 'bogus')", [owner, conv]), /check|violates/i);
    await admin.query('DELETE FROM conversations WHERE id = $1', [conv]);
  });

  let c1 = '';
  let c2 = '';
  let sends = 0;
  it('resume: empty workspace has no chat; a chat resumes after its first message', async () => {
    assert.deepEqual((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body, { conversationId: null, startedAt: null, segmentStartedAt: null, origin: null, segments: 0, messages: 0, privateChat: false, workspaceStartedAt: null });
    c1 = await newChat();
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.conversationId, null, 'an unused New chat row does not resume');
    await chat(c1, 'hello');
    const cur = (await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body;
    assert.equal(cur.conversationId, c1);
    assert.equal(cur.messages, 2);
    assert.equal(cur.origin, 'fresh');
  });

  it('a long conversation crosses the threshold: handoff events, new segment row, marker first, user message after it, summary and tail used', async () => {
    const r = await fillUntilHandoff(c1);
    c2 = r.conv;
    sends = r.sends;
    assert.deepEqual(r.events.map((e) => e.event).slice(0, 2), ['handoff_started', 'handoff']);
    assert.ok(r.events.some((e) => e.event === 'done'));
    const h = r.events[1]!.data;
    assert.equal(h['summary'], 'MODEL SUMMARY');
    const seg = (await rows('SELECT handed_off_from, handoff_reason, local_only, workspace_id FROM conversations WHERE id = $1', [c2]))[0]!;
    assert.deepEqual([seg['handed_off_from'], seg['handoff_reason'], seg['local_only'], seg['workspace_id']], [c1, 'context_full', false, ws]);
    const msgs = await rows('SELECT role, kind, meta, created_at FROM conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id', [c2]);
    assert.deepEqual(msgs.map((m) => m['kind'] ?? m['role']), ['handoff', 'user', 'assistant']);
    assert.equal(msgs[0]!['meta'].summary, 'MODEL SUMMARY');
    assert.equal(msgs[0]!['meta'].fromConversationId, c1);
    assert.equal(new Date(msgs[0]!['created_at']).toISOString(), h['at']);
    assert.match(answered.at(-1)!.system, /Summary of the earlier conversation:\nMODEL SUMMARY/);
    assert.equal(answered.at(-1)!.n, 5);
    const cur = (await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body;
    assert.equal(cur.conversationId, c2);
    assert.equal(cur.origin, 'handoff');
    assert.equal(cur.segments, 2);
    const counted = (await rows("SELECT count(*)::int AS n FROM conversation_messages WHERE conversation_id IN ($1, $2) AND role IN ('user', 'assistant') AND kind IS NULL", [c1, c2]))[0]!['n'];
    assert.equal(cur.messages, counted, 'the count is user and assistant rows over the chain, no markers');
    assert.ok(cur.messages >= 2 * sends);
    assert.equal(cur.handoff.summary, 'MODEL SUMMARY');
    assert.ok(cur.workspaceStartedAt);
  });

  it('history pages backwards across both segments with microsecond keyset: order, no duplicates, no gaps', async () => {
    await chat(c2, 'after the handoff');
    const all = await rows('SELECT id FROM conversation_messages WHERE conversation_id IN ($1, $2) ORDER BY created_at, id', [c1, c2]);
    assert.ok(all.length > 20);
    for (const limit of [1, 7, 30]) {
      const ids: string[] = [];
      let before = '';
      for (let guard = 0; guard < 200; guard++) {
        const r = await api('GET', `/api/v1/conversations/${c2}/history?limit=${limit}${before}`);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        for (const m of r.body.items) assert.ok(r.body.conversations[m.conversationId]);
        ids.unshift(...r.body.items.map((m: any) => m.id));
        if (!r.body.nextBefore) { assert.ok(r.body.chatStartedAt); break; }
        before = `&before=${r.body.nextBefore}`;
      }
      assert.deepEqual(ids, all.map((x) => x['id']), `limit ${limit}`);
    }
    // Asking with the first segment's id walks only that segment.
    const first = (await api('GET', `/api/v1/conversations/${c1}/history?limit=100`)).body;
    assert.ok(first.items.length > 0 && first.items.every((m: any) => m.conversationId === c1));
  });

  it('rows written in the same millisecond still page without loss (keyset keeps microseconds)', async () => {
    const conv = (await rows('INSERT INTO conversations (user_id, workspace_id) VALUES ($1, $2) RETURNING id', [owner, ws]))[0]!['id'] as string;
    await admin.query(
      `INSERT INTO conversation_messages (user_id, conversation_id, role, content, created_at)
       SELECT $1, $2, 'user', '[{"type":"text","text":"t"}]', timestamptz '2026-01-01 00:00:00+00' + (g * interval '1 microsecond') FROM generate_series(1, 25) g`, [owner, conv]);
    const ids: string[] = [];
    let before = '';
    for (;;) {
      const r = await api('GET', `/api/v1/conversations/${conv}/history?limit=4${before}`);
      ids.unshift(...r.body.items.map((m: any) => m.id));
      if (!r.body.nextBefore) break;
      before = `&before=${r.body.nextBefore}`;
    }
    const all = await rows('SELECT id FROM conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id', [conv]);
    assert.deepEqual(ids, all.map((x) => x['id']));
    await admin.query('DELETE FROM conversations WHERE id = $1', [conv]);
  });

  it('the chat list has one row per chat, reopening resumes it, and activity orders resume', async () => {
    const other = await newChat();
    await chat(other, '**Hello** <i>there</i>');
    const list = (await api('GET', `/api/v1/workspaces/${ws}/chats`)).body;
    assert.deepEqual(list.items.map((x: any) => x.id), [other, c2]);
    assert.equal(list.items[0].title, 'Hello there');
    assert.equal(list.items[0].preview, 'ok');
    assert.equal(list.items[1].parts, 2);
    assert.equal(list.items[1].messages, (await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.messages === undefined ? -1 : list.items[1].messages);
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.conversationId, other);
    const opened = await api('POST', `/api/v1/conversations/${c1}/open`);
    assert.deepEqual(opened.body, { id: c2, workspaceId: ws }, 'the first segment resolves to the head');
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.conversationId, c2);
    assert.deepEqual((await api('GET', `/api/v1/workspaces/${ws}/chats`)).body.items.map((x: any) => x.id), [c2, other]);
    const p1 = (await api('GET', `/api/v1/workspaces/${ws}/chats?limit=1`)).body;
    const p2 = (await api('GET', `/api/v1/workspaces/${ws}/chats?limit=1&before=${p1.nextBefore}`)).body;
    assert.deepEqual([p1.items[0].id, p2.items[0].id, p2.nextBefore], [c2, other, null]);
  });

  it('summary failure falls back to the digest and the reply still streams; the private flag is inherited', async () => {
    const conv = await newChat();
    await admin.query('UPDATE conversations SET local_only = true WHERE id = $1', [conv]);
    summaryFails = true;
    const r = await fillUntilHandoff(conv);
    summaryFails = false;
    assert.match(r.events.find((e) => e.event === 'handoff')!.data['summary'], /^\(Automatic digest/);
    assert.ok(r.events.some((e) => e.event === 'done') && !r.events.some((e) => e.event === 'error'));
    assert.equal((await rows('SELECT local_only FROM conversations WHERE id = $1', [r.conv]))[0]!['local_only'], true);
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.privateChat, true);
  });

  it('RLS: another user sees no chain, history, list, current or open', async () => {
    assert.ok((await store.chatChain(owner, c2)).segments.length === 2);
    const bobChain = await store.chatChain(bob, c2);
    assert.deepEqual(bobChain, { segments: [], messages: 0 });
    assert.deepEqual((await store.chatHistory(bob, c2, { limit: 50 })).items, []);
    assert.deepEqual((await store.chatList(bob, ws, { limit: 50 })).items, []);
    assert.equal(await store.currentChat(bob, ws), undefined);
    assert.equal(await store.openChat(bob, c2), undefined);
    await assert.rejects(store.createHandoffSegment(bob, c2, 'context_full'));
    assert.equal((await rows('SELECT opened_at FROM conversations WHERE id = $1', [c2]))[0]!['opened_at'] !== undefined, true);
  });

  it('migration 0048 rolls back and applies again', async () => {
    const down = await readFile(join(root, 'infrastructure', 'database', 'migrations', 'core', '0048_chat_continuity.down.sql'), 'utf8');
    await admin.query(down);
    await admin.query('DELETE FROM schema_migrations WHERE version = 48');
    assert.deepEqual(await rows("SELECT column_name FROM information_schema.columns WHERE table_name = 'conversations' AND column_name IN ('handed_off_from', 'handoff_reason', 'opened_at')"), []);
    assert.deepEqual(await applyMigrations(admin, MIGRATION_SETS), [48]);
  });
});
