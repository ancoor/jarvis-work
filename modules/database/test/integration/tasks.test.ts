/** Migration 0014 + the task repository on real PostgreSQL: owner-isolated, repeat rule enforced. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { TaskService } from '@jarvis/tasks';
import { Database } from '../../src/session.ts';
import { applyMigrations } from '../../src/migrate.ts';
import { UserRepository } from '../../src/repositories/core.ts';
import { scopedTaskRepo } from '../../src/repositories/tasks.ts';
import { MIGRATION_SETS } from '../../src/migration-sets.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

describe('tasks (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
  let admin: InstanceType<typeof import('pg').Client>;
  let appPool: InstanceType<typeof import('pg').Pool>;
  let alice: string;
  let bob: string;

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
  });

  after(async () => { await appPool?.end(); await admin?.end(); });

  it('creates, lists, completes (including repeating) and isolates owners', async () => {
    const svc = new TaskService(scopedTaskRepo(new Database(appPool)), () => new Date('2026-11-21T09:00:00Z'));
    const a = await svc.create(alice, { title: 'Pay rent', priority: 'high', dueAt: '2026-11-20T09:00:00Z', recurrence: 'monthly' });
    await svc.create(alice, { title: 'Suggested', source: 'ai' });
    assert.equal((await svc.list(alice)).length, 2);
    assert.equal((await svc.list(bob)).length, 0);
    assert.equal((await svc.list(alice, { confirmed: false })).length, 1);

    await svc.complete(alice, a.id);
    const after = (await svc.list(alice)).find((t) => t.id === a.id)!;
    assert.equal(after.status, 'open');
    assert.equal(after.dueAt, '2026-12-20T09:00:00.000Z');

    const d = await svc.dueSoon(alice, 60 * 86_400_000);
    assert.deepEqual(d.soon.map((t) => t.title), ['Pay rent']);

    await assert.rejects(svc.complete(bob, a.id), /No such task/);
    await assert.rejects(admin.query("INSERT INTO tasks (user_id, title, recurrence) VALUES ($1, 'bad', 'daily')", [alice]));
  });

  it('filters by workspace on real Postgres: a personal workspace also gets hand-made tasks with no workspace, a work workspace does not; the summary and due counts work for every workspace', async () => {
    const svc = new TaskService(scopedTaskRepo(new Database(appPool)), () => new Date('2026-11-21T09:00:00Z'));
    const home = (await admin.query("INSERT INTO workspaces (user_id, name, type) VALUES ($1, 'Home', 'personal') RETURNING id", [bob])).rows[0].id as string;
    const work = (await admin.query("INSERT INTO workspaces (user_id, name, type) VALUES ($1, 'Acme', 'company') RETURNING id", [bob])).rows[0].id as string;
    const due = '2026-11-21T15:00:00Z';
    await svc.create(bob, { title: 'work approved, due', dueAt: due, workspaceId: work });
    await svc.create(bob, { title: 'work draft one', workspaceId: work, source: 'ai' });
    await svc.create(bob, { title: 'work draft two', workspaceId: work, source: 'ai' });
    await svc.create(bob, { title: 'home approved', workspaceId: home });
    await svc.create(bob, { title: 'hand-made, no workspace', dueAt: due });

    const titles = async (f: { workspaceId: string; orUnassigned?: boolean }) => (await scopedTaskRepo(new Database(appPool)).list(bob, { status: 'open', ...f })).map((t) => t.title).sort();
    assert.deepEqual(await titles({ workspaceId: work }), ['work approved, due', 'work draft one', 'work draft two']);
    assert.deepEqual(await titles({ workspaceId: home, orUnassigned: true }), ['hand-made, no workspace', 'home approved'], 'the personal workspace also gets the one with no workspace');
    assert.deepEqual(await titles({ workspaceId: home }), ['home approved']);

    const spaces = [{ id: home, type: 'personal' }, { id: work, type: 'company' }];
    assert.deepEqual(await svc.summary(bob, spaces), { [home]: { open: 2, drafts: 0, due: 1 }, [work]: { open: 1, drafts: 2, due: 1 } });
    assert.deepEqual(await svc.dueCounts(bob, spaces), { [home]: 1, [work]: 1 });
    assert.deepEqual((await svc.dueSoon(bob, undefined, { workspaceId: home, orUnassigned: true })).soon.map((t) => t.title), ['hand-made, no workspace']);
  });

  it('records how a task was finished on real Postgres (how, note, link), clears it on Undo, refuses a bad how, and remembers a rejected draft per owner', async () => {
    const svc = new TaskService(scopedTaskRepo(new Database(appPool)), () => new Date('2026-11-23T10:00:00Z'));
    const t = await svc.create(alice, { title: 'Add CSV export' });
    await svc.linkDev(alice, t.id, 'a3f9c2');
    const built = await svc.completeFromBuild(alice, 'a3f9c2', 'https://github.com/acme/shop/pull/12');
    assert.deepEqual([built!.status, built!.completedHow, built!.completedLink], ['done', 'built_by_jarvis', 'https://github.com/acme/shop/pull/12']);
    const stored = (await svc.get(alice, t.id))!;
    assert.deepEqual([stored.completedHow, stored.completedLink, stored.completedAt], ['built_by_jarvis', 'https://github.com/acme/shop/pull/12', '2026-11-23T10:00:00.000Z']);

    await svc.setCompletion(alice, t.id, { how: 'already_done', note: 'Sam merged it by hand' });
    assert.deepEqual([(await svc.get(alice, t.id))!.completedHow, (await svc.get(alice, t.id))!.completedNote], ['already_done', 'Sam merged it by hand']);
    await svc.reopen(alice, t.id);
    const reopened = (await svc.get(alice, t.id))!;
    assert.deepEqual([reopened.status, reopened.completedHow, reopened.completedNote, reopened.completedLink, reopened.completedAt], ['open', undefined, undefined, undefined, undefined]);

    await assert.rejects(admin.query("UPDATE tasks SET completed_how = 'magic' WHERE id = $1", [t.id]), /check|violates/i);

    const draft = await svc.createDraft(alice, { title: 'Reply to Priya', sourceRef: 'slack:D1:77.0' });
    await svc.reject(alice, draft!.id);
    assert.equal(await svc.get(alice, draft!.id), undefined, 'the draft is gone');
    assert.equal(await svc.createDraft(alice, { title: 'Reply to Priya', sourceRef: 'slack:D1:77.0' }), undefined, 'and the same message is not suggested again');
    assert.ok(await svc.createDraft(bob, { title: 'Reply to Priya', sourceRef: 'slack:D1:77.0' }), 'another owner is not affected by Alice rejecting it');
  });
});
