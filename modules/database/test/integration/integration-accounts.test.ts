/** Migration 0011 + the account repository on real PostgreSQL: owner-isolated, unique labels per app. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Database } from '../../src/session.ts';
import { applyMigrations } from '../../src/migrate.ts';
import { UserRepository } from '../../src/repositories/core.ts';
import { scopedAccountRepo } from '../../src/repositories/integration-accounts.ts';
import { MIGRATION_SETS } from '../../src/migration-sets.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

describe('integration accounts (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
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

  it('stores work and personal accounts per owner, with assignment, and isolates owners', async () => {
    const repo = scopedAccountRepo(new Database(appPool));
    const ws = (await admin.query("INSERT INTO workspaces (user_id, name, type) VALUES ($1, 'Acme', 'company') RETURNING id", [alice])).rows[0].id as string;
    const work = await repo.insert(alice, { app: 'gmail', label: 'Work Gmail', kind: 'work', enabled: true, status: 'needs_sign_in', workspaceIds: [ws] });
    await repo.insert(alice, { app: 'gmail', label: 'Home Gmail', kind: 'personal', enabled: true, status: 'needs_sign_in' });
    const list = await repo.list(alice);
    assert.deepEqual(list.map((a) => [a.label, a.kind]), [['Home Gmail', 'personal'], ['Work Gmail', 'work']]);
    assert.deepEqual(list.find((a) => a.id === work)!.workspaceIds, [ws]);
    assert.deepEqual(await repo.list(bob), []);
    assert.equal(await repo.update(bob, work, { enabled: false }), false, 'cannot touch another owner\'s account');
    assert.equal(await repo.remove(bob, work), false);
  });

  it('updates in place, clears an assignment with null, and refuses a duplicate label', async () => {
    const repo = scopedAccountRepo(new Database(appPool));
    const [first] = await repo.list(alice);
    assert.equal(await repo.update(alice, first!.id, { label: 'Renamed', enabled: false, status: 'connected' }), true);
    const again = (await repo.list(alice)).find((a) => a.id === first!.id)!;
    assert.deepEqual([again.label, again.enabled, again.status], ['Renamed', false, 'connected']);
    const work = (await repo.list(alice)).find((a) => a.workspaceIds)!;
    await repo.update(alice, work.id, { workspaceIds: null });
    assert.equal((await repo.list(alice)).find((a) => a.id === work.id)!.workspaceIds, undefined);
    await assert.rejects(repo.insert(alice, { app: 'gmail', label: 'RENAMED', kind: 'work', enabled: true, status: 'needs_sign_in' }));
  });

  it('deletes', async () => {
    const repo = scopedAccountRepo(new Database(appPool));
    const [a] = await repo.list(alice);
    assert.equal(await repo.remove(alice, a!.id), true);
    assert.equal((await repo.list(alice)).some((x) => x.id === a!.id), false);
  });
});
