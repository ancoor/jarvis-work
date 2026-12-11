import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccountError, AccountService, INTEGRATION_APPS } from '../src/index.ts';
import type { AccountPatch, AccountRepo, IntegrationAccount } from '../src/index.ts';

class MemRepo implements AccountRepo {
  rows: (IntegrationAccount & { userId: string })[] = [];
  n = 0;
  async list(userId: string) { return this.rows.filter((r) => r.userId === userId).map(({ userId: _u, ...a }) => a); }
  async insert(userId: string, a: Omit<IntegrationAccount, 'id'>) { const id = `acc${++this.n}`; this.rows.push({ ...a, id, userId }); return id; }
  async update(userId: string, id: string, patch: AccountPatch) {
    const r = this.rows.find((x) => x.userId === userId && x.id === id);
    if (!r) return false;
    const { workspaceIds, ...rest } = patch;
    Object.assign(r, rest);
    if (workspaceIds === null) delete r.workspaceIds;
    else if (workspaceIds) r.workspaceIds = workspaceIds;
    return true;
  }
  async remove(userId: string, id: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((x) => !(x.userId === userId && x.id === id));
    return this.rows.length < before;
  }
}
const svc = () => new AccountService(new MemRepo());
const u = 'u1';

test('the catalog lists the apps the owner asked for, with how each signs in', () => {
  const ids = INTEGRATION_APPS.map((a) => a.id);
  assert.ok(ids.includes('gmail') && ids.includes('slack') && ids.includes('google-calendar'));
  assert.ok(INTEGRATION_APPS.every((a) => a.name && a.auth));
});

test('you can connect several accounts for one app, each work or personal', async () => {
  const s = svc();
  await s.create(u, { app: 'gmail', label: 'Work Gmail', kind: 'work' });
  await s.create(u, { app: 'gmail', label: 'Home Gmail', kind: 'personal' });
  await s.create(u, { app: 'slack', label: 'Acme Slack', kind: 'work' });
  const list = await s.list(u);
  assert.equal(list.length, 3);
  assert.deepEqual(list.filter((a) => a.app === 'gmail').map((a) => a.kind).sort(), ['personal', 'work']);
  assert.ok(list.every((a) => a.enabled && a.status === 'needs_sign_in'), 'new accounts start disabled from use until signed in');
});

test('validation: known app, label, kind, assignment', async () => {
  const s = svc();
  for (const bad of [
    { app: 'myspace', label: 'x', kind: 'work' },
    { app: 'gmail', label: '  ', kind: 'work' },
    { app: 'gmail', label: 'x'.repeat(100), kind: 'work' },
    { app: 'gmail', label: 'x', kind: 'sometimes' },
    { app: 'gmail', label: 'x', kind: 'work', workspaceIds: 'ws1' },
  ]) {
    await assert.rejects(s.create(u, bad as never), (e: unknown) => e instanceof AccountError && e.status === 400, JSON.stringify(bad));
  }
});

test('the same label twice for one app is refused, so work and personal are never confused', async () => {
  const s = svc();
  await s.create(u, { app: 'gmail', label: 'Main', kind: 'work' });
  await assert.rejects(s.create(u, { app: 'gmail', label: 'main', kind: 'personal' }), (e: unknown) => e instanceof AccountError && e.status === 409);
  await s.create(u, { app: 'slack', label: 'Main', kind: 'work' });
});

test('update: rename, enable/disable, move between workspaces; unknown id is 404', async () => {
  const s = svc();
  const { id } = await s.create(u, { app: 'gmail', label: 'A', kind: 'personal' });
  await s.update(u, id, { label: 'Renamed', enabled: false, workspaceIds: ['ws1'] });
  const a = (await s.list(u)).find((x) => x.id === id)!;
  assert.deepEqual([a.label, a.enabled, a.workspaceIds], ['Renamed', false, ['ws1']]);
  await s.update(u, id, { workspaceIds: null });
  assert.equal((await s.list(u)).find((x) => x.id === id)!.workspaceIds, undefined, 'null returns to the default pairing');
  await assert.rejects(s.update(u, 'nope', { enabled: true }), (e: unknown) => e instanceof AccountError && e.status === 404);
  await assert.rejects(s.update(u, id, { kind: 'bogus' as never }), (e: unknown) => e instanceof AccountError && e.status === 400);
});

test('an account that is not signed in is never used by the gateway', async () => {
  const { resolveAccount } = await import('../src/index.ts');
  const s = svc();
  await s.create(u, { app: 'gmail', label: 'Home', kind: 'personal' });
  const accounts = await s.list(u);
  const ws = { id: 'w', type: 'personal' as const, localOnly: false };
  assert.equal(resolveAccount(accounts, 'gmail', ws).kind, 'none');
  assert.equal(resolveAccount(accounts.map((a) => ({ ...a, status: 'connected' as const })), 'gmail', ws).kind, 'ok');
});

test('one owner cannot see or change another owner\'s accounts', async () => {
  const s = svc();
  const { id } = await s.create(u, { app: 'gmail', label: 'Mine', kind: 'work' });
  assert.deepEqual(await s.list('u2'), []);
  await assert.rejects(s.update('u2', id, { enabled: false }), (e: unknown) => e instanceof AccountError && e.status === 404);
  await assert.rejects(s.remove('u2', id), (e: unknown) => e instanceof AccountError && e.status === 404);
  await s.remove(u, id);
  assert.equal((await s.list(u)).length, 0);
});
