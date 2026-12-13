/** Sending an accepted task to the coding agents, and the Slack scan settings, over HTTP with fakes. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { Router } from '@jarvis/ai-provider-manager';
import { AttachmentService, TaskService } from '@jarvis/tasks';
import type { AttachmentMeta, AttachmentRepo, StoredAttachment } from '@jarvis/tasks';
import type { Task, TaskRepo } from '@jarvis/tasks';
import { InboxScanner } from '@jarvis/inbox';
import { App } from '../src/http.ts';
import { registerRoutes } from '../src/routes/index.ts';
import { DevRepoRegistry } from '../src/dev-repos.ts';
import { SlackScanSettings } from '../src/slack-scan.ts';
import { MemoryStore } from './memory-store.ts';
import type { Services } from '../src/services.ts';

const TOKEN = 'test-token';
const rows: Task[] = [];
const repo: TaskRepo = {
  list: async () => rows.map((t) => ({ ...t })),
  get: async (_u, id) => rows.find((t) => t.id === id),
  insert: async (_u, t) => { const id = `t${rows.length + 1}`; rows.push({ ...t, id, createdAt: 'x' }); return id; },
  update: async (_u, id, p) => { const t = rows.find((x) => x.id === id) as unknown as Record<string, unknown> | undefined; if (!t) return false; for (const [k, v] of Object.entries(p)) { if (v === null || v === undefined) delete t[k]; else t[k] = v; } return true; },
  remove: async () => true,
  hasSourceRef: async (_u, ref) => rows.some((t) => t.sourceRef === ref),
};

const created: { repoPath: string; title: string; instructions?: string; brief?: unknown; checks: string[]; grill?: boolean; attachments?: { name: string; mime: string; size: number }[] }[] = [];
const fakeDev = { create: async (_u: string, i: { repoPath: string; title: string; instructions?: string; brief?: unknown; checks?: string[]; grill?: boolean; attachments?: { name: string; mime: string; data: Uint8Array }[] }) => { created.push({ repoPath: i.repoPath, title: i.title, ...(i.instructions !== undefined ? { instructions: i.instructions } : {}), ...(i.brief ? { brief: i.brief } : {}), checks: i.checks ?? [], ...(i.grill !== undefined ? { grill: i.grill } : {}), ...(i.attachments ? { attachments: i.attachments.map((x) => ({ name: x.name, mime: x.mime, size: x.data.byteLength })) } : {}) }); return { id: '0190aaaa-0000-7000-8000-0000001a2b3c', status: 'working' }; } } as unknown as import('@jarvis/dev-workforce').DevTaskService;

const stored: (StoredAttachment & { userId: string })[] = [];
const attachRepo: AttachmentRepo = {
  add: async (u, x) => { const m = { id: `att${stored.length + 1}`, name: x.name, mime: x.mime, size: x.data.byteLength, createdAt: new Date().toISOString(), data: x.data, userId: u, ...(x.taskId ? { taskId: x.taskId } : {}) }; stored.push(m); const { data: _d, userId: _u, ...meta } = m; return meta as AttachmentMeta; },
  list: async (u, t) => stored.filter((r) => r.userId === u && (t ? r.taskId === t : !r.taskId)).map(({ data: _d, userId: _u, ...m }) => m),
  get: async (u, id) => stored.find((r) => r.userId === u && r.id === id),
  remove: async (u, id) => { const i = stored.findIndex((r) => r.userId === u && r.id === id); if (i < 0) return false; stored.splice(i, 1); return true; },
  purgeStaged: async () => {},
};
const PNG64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]).toString('base64');

let server: Server;
let base: string;
let repoId = '';
async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

before(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jbuild-'));
  const devRepos = new DevRepoRegistry(dir);
  repoId = (await devRepos.add({ name: 'shop', path: 'D:\\code\\shop', checks: ['pnpm test'] })).id;
  const router = new Router({ adapterFor: async () => { throw new Error('unused'); }, recorder: { record: () => {} } });
  const scanner = new InboxScanner({
    accounts: async () => [], fetchNew: async () => { throw new Error('unused'); }, draft: async () => undefined, createDraft: async () => false,
    loadState: async () => undefined, saveState: async () => {}, today: async () => ({ date: '2026-11-22', weekday: 'Sunday', ownerName: '' }),
  });
  const services = { store: new MemoryStore(), router, adapters: { create: () => { throw new Error('unused'); } }, tasks: new TaskService(repo), attachments: new AttachmentService(attachRepo), dev: fakeDev, devRepos, slackScan: new SlackScanSettings(dir), slackScanner: scanner } as unknown as Services;
  const app = new App({ token: TOKEN, publicPaths: ['/api/v1/health'] });
  registerRoutes(app, services);
  server = await app.listen(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  await api('POST', '/api/v1/setup', { displayName: 'Owner', timeZone: 'UTC' });
});
after(() => { server?.close(); });

describe('Build from an accepted task', () => {
  it('only an accepted, open, not-yet-built task can be built; the owner\'s own instructions are what the agent gets', async () => {
    const draft = (await createDraftRow('Send the Q3 report', 'slack:D1:1.0'));
    const text = 'Add an export button to the reports page that downloads the Q3 report as CSV, with a test.';
    assert.equal((await api('POST', `/api/v1/tasks/${draft}/build`, { repoId, instructions: text })).status, 409, 'a draft cannot be built until accepted');
    assert.equal((await api('POST', `/api/v1/tasks/${draft}/confirm`)).status, 200);
    assert.equal((await api('POST', `/api/v1/tasks/${draft}/build`, { repoId: 'missing', instructions: text })).status, 400, 'a repository is required');
    const ok = await api('POST', `/api/v1/tasks/${draft}/build`, { repoId, instructions: text });
    assert.equal(ok.status, 202);
    assert.equal(ok.body.devTaskId, '1a2b3c', 'the short id of the coding task');
    assert.deepEqual(created.at(-1), { repoPath: 'D:\\code\\shop', title: 'Send the Q3 report', instructions: text, checks: ['pnpm test'], grill: true }, 'grilling is on unless the owner turns it off');
    assert.equal(rows.find((t) => t.id === draft)!.devTaskId, '1a2b3c');
    assert.equal((await api('POST', `/api/v1/tasks/${draft}/build`, { repoId, instructions: text })).status, 409, 'not twice');
    assert.equal((await api('POST', '/api/v1/tasks/nope/build', { repoId, instructions: text })).status, 404);
  });
});

async function createDraftRow(title: string, ref: string): Promise<string> {
  const t = await new TaskService(repo).createDraft('u', { title, sourceRef: ref });
  return t!.id;
}

describe('Slack scan settings', () => {
  it('is off by default, can be turned on with a sensible interval, and rejects silly intervals', async () => {
    const off = await api('GET', '/api/v1/inbox/scan');
    assert.deepEqual([off.body.enabled, off.body.everyMinutes, off.body.lastRun, off.body.running], [false, 15, null, false]);
    assert.deepEqual(off.body.sources, { slack: true, gmail: false }, 'Gmail is a separate consent and starts off');
    assert.deepEqual((await api('PUT', '/api/v1/inbox/scan', { sources: { gmail: true } })).body.sources, { slack: true, gmail: true });
    assert.deepEqual((await api('PUT', '/api/v1/inbox/scan', { sources: { gmail: false, slack: 'yes' } })).body.sources, { slack: true, gmail: false }, 'only real booleans are accepted');
    assert.equal((await api('PUT', '/api/v1/inbox/scan', { enabled: true, everyMinutes: 30 })).body.everyMinutes, 30);
    assert.equal((await api('PUT', '/api/v1/inbox/scan', { everyMinutes: 1 })).status, 400);
    assert.equal((await api('PUT', '/api/v1/inbox/scan', { everyMinutes: 9999 })).status, 400);
    assert.equal((await api('GET', '/api/v1/inbox/scan')).body.enabled, true);
    const scan = await api('POST', '/api/v1/inbox/scan/now');
    assert.deepEqual([scan.status, scan.body.accounts, scan.body.drafts], [200, 0, 0]);
    assert.equal((await api('GET', '/api/v1/inbox/scan')).body.lastRun.drafts, 0);
  });
});

describe('Screenshots and the brief when building', () => {
  it('a screenshot is attached to a task, listed, shown back, and removed; bad uploads are refused with plain messages', async () => {
    const task = await createDraftRow('Fix the header', 'slack:D9:9.0');
    const up = await api('POST', '/api/v1/attachments', { name: 'before.png', dataBase64: PNG64, taskId: task });
    assert.equal(up.status, 201);
    assert.deepEqual([up.body.name, up.body.mime, up.body.size, up.body.taskId], ['before.png', 'image/png', 11, task]);
    assert.deepEqual((await api('GET', `/api/v1/attachments?taskId=${task}`)).body.map((a: { name: string }) => a.name), ['before.png']);
    assert.deepEqual((await api('GET', '/api/v1/attachments')).body, [], 'a task\'s screenshot is not in the staged list');
    const one = await api('GET', `/api/v1/attachments/${up.body.id}`);
    assert.equal(one.body.dataUrl, `data:image/png;base64,${PNG64}`);
    assert.equal((await api('POST', '/api/v1/attachments', { name: 'x.png', dataBase64: Buffer.from('not an image at all').toString('base64') })).status, 415);
    assert.equal((await api('POST', '/api/v1/attachments', { name: 'x.png' })).status, 400);
    assert.equal((await api('DELETE', `/api/v1/attachments/${up.body.id}`)).status, 200);
    assert.equal((await api('GET', `/api/v1/attachments/${up.body.id}`)).status, 404);
  });

  it('Build sends the structured brief, the task\'s screenshots and the grilling flag; the owner can turn grilling off', async () => {
    const task = await createDraftRow('Round the totals', 'slack:D8:8.0');
    await api('POST', `/api/v1/tasks/${task}/confirm`);
    await api('POST', '/api/v1/attachments', { name: 'shot.png', dataBase64: PNG64, taskId: task });
    const brief = { goal: 'Round invoice totals half-up.', requirements: '- half-up' };
    const ok = await api('POST', `/api/v1/tasks/${task}/build`, { repoId, brief });
    assert.equal(ok.status, 202);
    assert.deepEqual(created.at(-1), { repoPath: 'D:\\code\\shop', title: 'Round the totals', brief, checks: ['pnpm test'], grill: true, attachments: [{ name: 'shot.png', mime: 'image/png', size: 11 }] });

    const other = await createDraftRow('Add a footer', 'slack:D7:7.0');
    await api('POST', `/api/v1/tasks/${other}/confirm`);
    await api('POST', `/api/v1/tasks/${other}/build`, { repoId, instructions: 'Add a footer to every page, with a test for it.', grill: false });
    assert.equal(created.at(-1)!.grill, false);
    assert.equal(created.at(-1)!.attachments, undefined, 'no screenshots, none sent');
  });

  it('the exact text of a brief can be previewed, and a brief without a goal is refused', async () => {
    const r = await api('POST', '/api/v1/dev/brief/preview', { brief: { goal: 'Round invoice totals half-up.', background: 'Priya asked.' } });
    assert.equal(r.status, 200);
    assert.match(r.body.text, /^<goal>\nRound invoice totals half-up\.\n<\/goal>\n\n<background>/);
    assert.match(r.body.text, /<acceptance_criteria>/);
    assert.equal((await api('POST', '/api/v1/dev/brief/preview', { brief: { background: 'x' } })).status, 400);
  });
});
