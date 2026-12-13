/**
 * Context meter and manual handoff on REAL PostgreSQL (docs/design/CHAT-CONTINUITY.md, "Context meter and manual handoff"):
 * GET /conversations/:id/context agrees with the budget the send path hands off at, and POST /conversations/:id/handoff hands a
 * chat off at any fill level, stays private, refuses a chat with nothing to summarise, and never runs beside a send or another
 * handoff. Provider calls are fake. Skipped unless JARVIS_TEST_DATABASE_URL is set.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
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
import { HANDOFF_THRESHOLD } from '../src/handoff.ts';
import { messageTokens } from '../src/context-fit.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const TOKEN = 'integration-token';

describe('context meter and manual handoff on real Postgres', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let admin: InstanceType<typeof import('pg').Client>;
  let appPool: InstanceType<typeof import('pg').Pool>;
  let server: Server;
  let base: string;
  let store: PgStore;
  let owner: string;
  let bob: string;
  let ws: string;
  let summaryFails = false;
  /** While set, a summary request waits for it (the chat is "busy" meanwhile); `entered` resolves when the request arrives. */
  let gate: Promise<void> | undefined;
  let entered: (() => void) | undefined;
  let lastSystem = '';

  const adapter: ProviderAdapter = {
    providerId: 'llamacpp', supportedCapabilities: ['text', 'streaming'],
    async validateConnection() { return { ok: true, checkedAt: '' }; }, async listModels() { return []; },
    async generate(r: GenerateRequest): Promise<GenerateResponse> {
      entered?.();
      if (gate) await gate;
      if (summaryFails) throw Object.assign(new Error('boom'), { code: 'network_failure' });
      return { text: 'MODEL SUMMARY', toolCalls: [], stopReason: 'end_turn', modelId: r.modelId, usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 } };
    },
    async *stream(r: GenerateRequest): AsyncIterable<StreamEvent> {
      lastSystem = r.system ?? '';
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
  const ctxOf = async (id: string) => (await api('GET', `/api/v1/conversations/${id}/context`)).body as Record<string, any>;
  const filler = (i: number) => `message ${i}: ${'lorem ipsum '.repeat(33)}`;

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

  it('an unknown or another user\'s chat is 404 on both endpoints', async () => {
    const nope = '018f0000-0000-7000-8000-000000000000';
    assert.equal((await api('GET', `/api/v1/conversations/${nope}/context`)).status, 404);
    assert.equal((await api('POST', `/api/v1/conversations/${nope}/handoff`, {})).status, 404);
    const bobWs = (await rows("INSERT INTO workspaces (user_id, name, type) VALUES ($1, 'Bob', 'personal') RETURNING id", [bob]))[0]!['id'];
    const bobConv = (await rows('INSERT INTO conversations (user_id, workspace_id) VALUES ($1, $2) RETURNING id', [bob, bobWs]))[0]!['id'];
    assert.equal((await api('GET', `/api/v1/conversations/${bobConv}/context`)).status, 404);
    assert.equal((await api('POST', `/api/v1/conversations/${bobConv}/handoff`, {})).status, 404);
    assert.equal(await store.chatHead(owner, bobConv), undefined);
    assert.equal(await store.chatHead(bob, nope), undefined);
  });

  it('an empty chat: window and model, only the system prompt used, nothing to hand off', async () => {
    const c = await newChat();
    const r = await api('GET', `/api/v1/conversations/${c}/context`);
    assert.equal(r.status, 200);
    const x = r.body;
    assert.equal(x.modelId, 'local-chat');
    assert.equal(typeof x.modelLabel, 'string');
    assert.equal(x.estimated, true);
    assert.equal(x.handoffAt, HANDOFF_THRESHOLD);
    assert.equal(x.windowTokens, 4096);
    assert.equal(x.usableTokens, 4096 - 1024 - 200, 'window minus the answer room (a quarter) minus the margin');
    assert.ok(x.usedTokens > 0 && x.usedTokens < 40, 'just the system prompt');
    assert.equal(x.ratio, x.usedTokens / x.usableTokens);
    assert.equal(x.canHandOff, false);
    assert.equal(x.cannotHandOffReason, 'nothing_to_summarize');
  });

  it('usage grows with every message and crosses 0.75 exactly where the automatic handoff fires', async () => {
    const c = await newChat();
    let prev = (await ctxOf(c)).usedTokens as number;
    let before: Record<string, any> = await ctxOf(c);
    let fired = 0;
    for (let i = 1; i <= 40 && !fired; i++) {
      before = await ctxOf(c);
      const ev = await chat(c, filler(i));
      if (ev.some((e) => e.event === 'handoff')) { fired = i; break; }
      const now = await ctxOf(c);
      assert.ok(now.usedTokens > prev, 'used grows');
      assert.ok(now.ratio < HANDOFF_THRESHOLD || i > 1, 'sanity');
      // What the send path put in front of the model is what the meter counts: system + stored messages.
      const stored = await rows("SELECT content FROM conversation_messages WHERE conversation_id = $1 AND kind IS NULL AND role IN ('user','assistant')", [c]);
      const expected = Math.ceil(lastSystem.length / 4) + stored.reduce((n, m) => n + messageTokens({ role: 'user', content: m['content'] }), 0);
      assert.equal(now.usedTokens, expected, 'meter equals what was sent');
      prev = now.usedTokens;
    }
    assert.ok(fired > 3, 'the chat filled up and handed off');
    // The send that handed off: the meter before it, plus the new message, was at or over the threshold; a send earlier than it was not.
    const incoming = messageTokens({ role: 'user', content: filler(fired) });
    assert.ok((before['usedTokens'] + incoming) / before['usableTokens'] >= HANDOFF_THRESHOLD, `${before['usedTokens']} + ${incoming} of ${before['usableTokens']}`);
    const lastBefore = (before['usedTokens'] as number) / before['usableTokens'];
    assert.ok(lastBefore < HANDOFF_THRESHOLD, 'the chat was below the threshold before that send');
    // After it, any id of the chat reports the new, nearly empty segment.
    const head = (await rows('SELECT id FROM conversations WHERE handed_off_from = $1', [c]))[0]!['id'] as string;
    const after = await ctxOf(c);
    assert.ok(after.ratio < 0.5);
    assert.deepEqual(await ctxOf(head), after, 'same chat, same numbers whichever segment id is asked');
  });

  let c1 = '';
  let c2 = '';
  it('a manual handoff at low fill: summary, new segment, marker row with reason manual and a carried tail of 4', async () => {
    c1 = await newChat();
    await chat(c1, 'hello one'); await chat(c1, 'hello two'); await chat(c1, 'hello three');
    const meter = await ctxOf(c1);
    assert.ok(meter.ratio < 0.2, `fill is ${meter.ratio}`);
    assert.equal(meter.canHandOff, true);
    assert.equal(meter.cannotHandOffReason, undefined);
    const r = await api('POST', `/api/v1/conversations/${c1}/handoff`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    c2 = r.body.conversationId;
    assert.notEqual(c2, c1);
    assert.equal(r.body.summary, 'MODEL SUMMARY');
    assert.equal(r.body.reason, 'manual');
    const seg = (await rows('SELECT handed_off_from, handoff_reason, local_only, workspace_id FROM conversations WHERE id = $1', [c2]))[0]!;
    assert.deepEqual([seg['handed_off_from'], seg['handoff_reason'], seg['local_only'], seg['workspace_id']], [c1, 'manual', false, ws]);
    const msgs = await rows('SELECT id, role, kind, meta, created_at FROM conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id', [c2]);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]!['kind'], 'handoff');
    assert.equal(msgs[0]!['meta'].reason, 'manual');
    assert.equal(msgs[0]!['meta'].fromConversationId, c1);
    assert.equal(new Date(msgs[0]!['created_at']).toISOString(), r.body.at);
    const old = await rows("SELECT id FROM conversation_messages WHERE conversation_id = $1 AND kind IS NULL AND role IN ('user','assistant') ORDER BY created_at, id", [c1]);
    assert.equal(old.length, 6);
    assert.equal(msgs[0]!['meta'].carryFromMessageId, old[2]!['id'], 'the last 4 of 6 turns are carried');
  });

  it('chat/current, history and the chats list show the manual handoff; the next send uses summary and tail', async () => {
    const cur = (await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body;
    assert.equal(cur.conversationId, c2);
    assert.equal(cur.origin, 'handoff');
    assert.equal(cur.handoff.reason, 'manual');
    assert.equal(cur.handoff.summary, 'MODEL SUMMARY');
    assert.equal(cur.segments, 2);
    const hist = (await api('GET', `/api/v1/conversations/${c2}/history?limit=100`)).body;
    const marker = hist.items.find((m: any) => m.kind === 'handoff');
    assert.ok(marker, 'the seam is in the history');
    assert.equal(marker.conversationId, c2);
    assert.equal(marker.meta.reason, 'manual');
    assert.equal(hist.items.filter((m: any) => m.conversationId === c1).length, 6);
    assert.equal(hist.conversations[c2].origin, 'handoff');
    const list = (await api('GET', `/api/v1/workspaces/${ws}/chats`)).body.items;
    const mine = list.find((x: any) => x.id === c2);
    assert.ok(mine && mine.parts === 2);
    assert.ok(!list.some((x: any) => x.id === c1), 'one row per chat, identified by its newest segment');
    // The meter now describes the new segment: summary and carried tail, no own turns yet.
    const m = await ctxOf(c1);
    assert.equal(m.canHandOff, false);
    assert.equal(m.cannotHandOffReason, 'nothing_to_summarize');
    await chat(c2, 'carry on');
    assert.match(lastSystem, /Summary of the earlier conversation:\nMODEL SUMMARY/);
    const after = await ctxOf(c2);
    const tokensOf = (rs: Record<string, any>[]) => rs.reduce((n, x) => n + messageTokens({ role: 'user', content: x['content'] }), 0);
    const own = await rows("SELECT content FROM conversation_messages WHERE conversation_id = $1 AND kind IS NULL AND role IN ('user','assistant')", [c2]);
    const carried = (await rows("SELECT content FROM conversation_messages WHERE conversation_id = $1 AND kind IS NULL AND role IN ('user','assistant') ORDER BY created_at, id", [c1])).slice(-4);
    assert.equal(after.usedTokens, Math.ceil(lastSystem.length / 4) + tokensOf(own) + tokensOf(carried), 'system with summary + own + carried tail');
  });

  it('a chat with fewer than two turns answers 409 nothing_to_summarize, and so does a chat just handed off', async () => {
    const empty = await newChat();
    const e = await api('POST', `/api/v1/conversations/${empty}/handoff`, {});
    assert.equal(e.status, 409);
    assert.equal(e.body.error.code, 'nothing_to_summarize');
    await admin.query("INSERT INTO conversation_messages (user_id, conversation_id, role, content, trust) VALUES ($1, $2, 'user', '[{\"type\":\"text\",\"text\":\"alone\"}]', 'user')", [owner, empty]);
    assert.equal((await api('POST', `/api/v1/conversations/${empty}/handoff`, {})).body.error.code, 'nothing_to_summarize');
    assert.equal((await rows('SELECT count(*)::int AS n FROM conversations WHERE handed_off_from = $1', [empty]))[0]!['n'], 0, 'nothing was created');
    const fresh = await api('POST', `/api/v1/conversations/${c2}/handoff`, {});
    // c2 now holds one exchange of its own after "carry on", so it can hand off; hand off again straight away must not.
    assert.equal(fresh.status, 200);
    const again = await api('POST', `/api/v1/conversations/${fresh.body.conversationId}/handoff`, {});
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'nothing_to_summarize');
  });

  it('a stale id (not the newest segment) answers 409 not_current with the current id and changes nothing', async () => {
    const before = (await rows('SELECT count(*)::int AS n FROM conversations'))[0]!['n'];
    const r = await api('POST', `/api/v1/conversations/${c1}/handoff`, {});
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'not_current');
    assert.ok(r.body.error.details.conversationId);
    assert.notEqual(r.body.error.details.conversationId, c1);
    assert.equal((await rows('SELECT count(*)::int AS n FROM conversations'))[0]!['n'], before);
  });

  it('a private chat stays private through a manual handoff, and a failing summary falls back to the digest', async () => {
    const conv = await newChat();
    await chat(conv, 'secret one'); await chat(conv, 'secret two');
    await admin.query('UPDATE conversations SET local_only = true WHERE id = $1', [conv]);
    assert.equal((await ctxOf(conv)).modelId, 'local-chat');
    summaryFails = true;
    const r = await api('POST', `/api/v1/conversations/${conv}/handoff`, {});
    summaryFails = false;
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.summary, /^\(Automatic digest/);
    assert.equal((await rows('SELECT local_only FROM conversations WHERE id = $1', [r.body.conversationId]))[0]!['local_only'], true);
    assert.equal((await api('GET', `/api/v1/workspaces/${ws}/chat/current`)).body.privateChat, true);
  });

  it('busy: a second handoff and a send on the same chat are refused while one is running, and the lock is released after', async () => {
    const conv = await newChat();
    await chat(conv, 'one'); await chat(conv, 'two');
    let release!: () => void;
    gate = new Promise<void>((r) => { release = r; });
    const seen = new Promise<void>((r) => { entered = r; });
    const safety = setTimeout(() => release(), 3000); // a broken lock must fail the test, not hang it
    const first = api('POST', `/api/v1/conversations/${conv}/handoff`, {});
    await seen;
    const second = await api('POST', `/api/v1/conversations/${conv}/handoff`, {});
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'busy');
    const send = await fetch(`${base}/api/v1/conversations/${conv}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'during' }) });
    assert.equal(send.status, 409);
    assert.equal(((await send.json()) as any).error.code, 'busy');
    gate = undefined; entered = undefined;
    release();
    clearTimeout(safety);
    const done = await first;
    assert.equal(done.status, 200);
    assert.equal((await rows('SELECT count(*)::int AS n FROM conversations WHERE handed_off_from = $1', [conv]))[0]!['n'], 1, 'exactly one new segment');
    // Released: a send now works on the new segment (no busy), and the old id is simply stale.
    assert.equal((await chat(done.body.conversationId, 'after')).some((e) => e.event === 'done'), true);
    assert.equal((await api('POST', `/api/v1/conversations/${done.body.conversationId}/handoff`, {})).status, 200);
  });
});
