/** Migration 0021 + the notifications repository on real PostgreSQL: notices dedupe and stay owner-isolated. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { NotificationService, DEFAULT_QUIET } from '@jarvis/notifications';
import { Database } from '../../src/session.ts';
import { applyMigrations } from '../../src/migrate.ts';
import { UserRepository } from '../../src/repositories/core.ts';
import { scopedNoticeRepo } from '../../src/repositories/notifications.ts';
import { MIGRATION_SETS } from '../../src/migration-sets.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

describe('notifications (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let admin: InstanceType<typeof import('pg').Client>;
  let appPool: InstanceType<typeof import('pg').Pool>;
  let alice: string;
  let bob: string;
  let personal: string;
  let work: string;

  before(async () => {
    const pg = await import('pg');
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await applyMigrations(admin, MIGRATION_SETS);
    await admin.query("DROP ROLE IF EXISTS jarvis_test_app; CREATE ROLE jarvis_test_app LOGIN PASSWORD 'test' IN ROLE jarvis_app;");
    const u = new URL(url!);
    u.username = 'jarvis_test_app';
    u.password = 'test';
    appPool = new pg.Pool({ connectionString: u.toString() });
    alice = await new UserRepository().createOwner(admin, { displayName: 'Alice' });
    bob = await new UserRepository().createOwner(admin, { displayName: 'Bob' });
    const space = async (name: string, type: string) => (await admin.query<{ id: string }>('INSERT INTO workspaces (user_id, name, type) VALUES ($1, $2, $3) RETURNING id', [alice, name, type])).rows[0]!.id;
    personal = await space('Personal', 'personal');
    work = await space('Work', 'company');
  });

  after(async () => { await appPool?.end(); await admin?.end(); });

  it('stores one notice per key, lists newest first, marks read, prunes old read ones, and isolates owners', async () => {
    const repo = scopedNoticeRepo(new Database(appPool));
    let now = new Date('2026-11-22T12:00:00Z');
    const svc = new NotificationService({ repo, quiet: async () => DEFAULT_QUIET, timeZone: async () => 'UTC', now: () => now });
    const a = await svc.notify(alice, { kind: 'task_due', title: 'First', dedupeKey: 'k1', screen: 'tasks' });
    assert.ok(a);
    assert.equal(await svc.notify(alice, { kind: 'task_due', title: 'Duplicate', dedupeKey: 'k1' }), undefined);
    now = new Date('2026-11-22T23:00:00Z');
    const b = await svc.notify(alice, { kind: 'backup_problem', title: 'Second', dedupeKey: 'k2', body: 'why' });
    assert.equal(b!.silent, true, 'arrived in quiet hours');
    assert.deepEqual((await svc.list(alice, personal)).map((n) => n.title), ['Second', 'First']);
    assert.equal(await svc.unreadCount(alice, personal), 2);
    assert.equal(await svc.unreadCount(bob, personal), 0);
    assert.deepEqual(await svc.list(bob, personal), []);
    await svc.markRead(bob, 'all', personal);
    assert.equal(await svc.unreadCount(alice, personal), 2, "another owner cannot mark them read");
    await svc.markRead(alice, [a!.id, 'not-a-uuid'], personal);
    assert.equal(await svc.unreadCount(alice, personal), 1);
    await svc.markRead(alice, 'all', personal);
    now = new Date(Date.now() + 60_000); // created_at is the database's real clock, so the cutoff must be after it
    assert.equal(await svc.prune(alice, 0), 2, 'read notices older than the cutoff are removed');
    assert.equal((await svc.list(alice, personal)).length, 0);
  });

  it('shows a workspace its own notices plus the ones for every workspace, and mark-all-read touches only those', async () => {
    const repo = scopedNoticeRepo(new Database(appPool));
    const svc = new NotificationService({ repo, quiet: async () => DEFAULT_QUIET, timeZone: async () => 'UTC', now: () => new Date('2026-11-22T12:00:00Z') });
    await svc.notify(alice, { kind: 'task_drafts', title: 'Work drafts', dedupeKey: 'w-1', workspaceId: work });
    await svc.notify(alice, { kind: 'task_due', title: 'Personal due', dedupeKey: 'p-1', workspaceId: personal });
    await svc.notify(alice, { kind: 'backup_problem', title: 'Backup', dedupeKey: 'g-1' });
    const titles = async (ws: string) => (await svc.list(alice, ws)).map((n) => n.title).sort();
    assert.deepEqual(await titles(personal), ['Backup', 'Personal due']);
    assert.deepEqual(await titles(work), ['Backup', 'Work drafts']);
    assert.equal((await svc.list(alice, work)).find((n) => n.title === 'Work drafts')!.workspaceId, work);
    assert.equal((await svc.list(alice, work)).find((n) => n.title === 'Backup')!.workspaceId, undefined);
    assert.equal(await svc.unreadCount(alice, personal), 2);
    assert.equal(await svc.unreadCount(alice, work), 2);
    await svc.markRead(alice, 'all', personal);
    assert.equal(await svc.unreadCount(alice, personal), 0);
    assert.equal(await svc.unreadCount(alice, work), 1, "Work's own notice is still unread");
  });

  it('migration 0046 tags old due-task notices with the workspace of their task and leaves untraceable ones for every workspace', async () => {
    // Undo the column to look like before 0046, then run the backfill SQL again.
    const taskIn = async (ws: string | null) => (await admin.query<{ id: string }>("INSERT INTO tasks (user_id, title, workspace_id) VALUES ($1, 'old', $2) RETURNING id", [alice, ws])).rows[0]!.id;
    const t1 = await taskIn(work);
    const t2 = await taskIn(null);
    const put = (kind: string, key: string) => admin.query('INSERT INTO notifications (user_id, kind, title, dedupe_key) VALUES ($1,$2,$3,$4)', [alice, kind, key, key]);
    await put('task_overdue', `task-overdue:${t1}:2026-11-20`);
    await put('task_due', `task-due:${t2}:2026-11-20`);
    await put('dev_task', 'dev:abc:ready:0');
    const sql = (await readFile(join(root, 'infrastructure', 'database', 'migrations', 'core', '0046_notification_workspace.sql'), 'utf8')).replace(/ALTER TABLE[^;]*;|CREATE INDEX[^;]*;|BEGIN;|COMMIT;/g, '');
    await admin.query(sql);
    const ws = async (key: string) => (await admin.query<{ workspace_id: string | null }>('SELECT workspace_id FROM notifications WHERE dedupe_key = $1', [key])).rows[0]!.workspace_id;
    assert.equal(await ws(`task-overdue:${t1}:2026-11-20`), work);
    assert.equal(await ws(`task-due:${t2}:2026-11-20`), personal, 'a task with no workspace counts as personal');
    assert.equal(await ws('dev:abc:ready:0'), null);
  });
});
