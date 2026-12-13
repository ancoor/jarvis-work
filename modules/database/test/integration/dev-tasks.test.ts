/** Migration 0020 + the dev-task repository on real PostgreSQL: tasks round-trip and stay owner-isolated. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DevTaskService } from '@jarvis/dev-workforce';
import { Database } from '../../src/session.ts';
import { applyMigrations } from '../../src/migrate.ts';
import { UserRepository } from '../../src/repositories/core.ts';
import { scopedDevRepo } from '../../src/repositories/dev-tasks.ts';
import { MIGRATION_SETS } from '../../src/migration-sets.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

describe('dev tasks (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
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

  const base = { repoPath: 'D:\r', title: 'T', instructions: 'x'.repeat(30), status: 'working' as const, phase: 'setup' as const, branch: 'jarvis/t-1', baseRef: 'abc', baseBranch: 'main', worktreePath: 'D:\w', checkCommands: ['pnpm test'], result: {} };

  it('round-trips a task, applies partial updates, hides it from other owners, and enforces the status values', async () => {
    const repo = scopedDevRepo(new Database(appPool));
    const t = await repo.create(alice, base);
    await repo.update(alice, t.id, { phase: 'checks', result: { checks: [{ command: 'pnpm test', passed: false, exitCode: 1, timedOut: false, tail: 'boom' }] } });
    await repo.update(alice, t.id, { status: 'needs_work', phase: 'done', error: 'x' });
    const back = (await repo.get(alice, t.id))!;
    assert.deepEqual([back.status, back.phase, back.error, back.checkCommands], ['needs_work', 'done', 'x', ['pnpm test']]);
    assert.equal(back.result.checks![0]!.tail, 'boom');
    await repo.update(alice, t.id, { error: null });
    assert.equal((await repo.get(alice, t.id))!.error, undefined);
    assert.equal(await repo.get(bob, t.id), undefined);
    assert.equal((await repo.list(bob)).length, 0);
    await repo.update(bob, t.id, { status: 'failed' });
    assert.equal((await repo.get(alice, t.id))!.status, 'needs_work', 'another owner cannot change it');
    await assert.rejects(repo.update(alice, t.id, { status: 'bogus' as never }), /check|violates/i);
    assert.equal(await repo.get(alice, 'not-a-uuid'), undefined);
    assert.equal(typeof DevTaskService, 'function');
  });
});
