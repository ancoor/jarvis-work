/** Migration 0028 + the attachment repository on real PostgreSQL: images round-trip byte for byte, belong to a task, and stay owner-isolated. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { AttachmentService } from '@jarvis/tasks';
import { Database } from '../../src/session.ts';
import { applyMigrations } from '../../src/migrate.ts';
import { UserRepository } from '../../src/repositories/core.ts';
import { scopedAttachmentRepo } from '../../src/repositories/attachments.ts';
import { scopedTaskRepo } from '../../src/repositories/tasks.ts';
import { MIGRATION_SETS } from '../../src/migration-sets.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 128, 7]);

describe('attachments (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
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

  it('stores an image byte for byte under a task, lists it without its data, hides it from other owners, and goes when the task goes', async () => {
    const db = new Database(appPool);
    const repo = scopedAttachmentRepo(db);
    const task = await scopedTaskRepo(db).insert(alice, { title: 'Fix the header', status: 'open', priority: 'normal', recurrence: 'none', source: 'user', confirmed: true } as never);
    const meta = await repo.add(alice, { taskId: task, name: 'before.png', mime: 'image/png', data: PNG });
    assert.deepEqual([meta.name, meta.mime, meta.size, meta.taskId], ['before.png', 'image/png', PNG.byteLength, task]);

    const back = (await repo.get(alice, meta.id))!;
    assert.deepEqual([...back.data], [...PNG], 'the same bytes come back');
    assert.deepEqual((await repo.list(alice, task)).map((a) => a.id), [meta.id]);
    assert.deepEqual(await repo.list(alice), [], 'a task\'s image is not in the staged list');

    assert.equal(await repo.get(bob, meta.id), undefined, 'another owner cannot read it');
    assert.deepEqual(await repo.list(bob, task), []);
    assert.equal(await repo.remove(bob, meta.id), false, 'nor delete it');

    await admin.query('DELETE FROM tasks WHERE id = $1', [task]);
    assert.equal(await repo.get(alice, meta.id), undefined, 'the image went with its task');
  });

  it('keeps staged uploads separate, purges old ones, and refuses a non-image or an oversized row at the database too', async () => {
    const db = new Database(appPool);
    const repo = scopedAttachmentRepo(db);
    const a = await repo.add(alice, { name: 'staged.png', mime: 'image/png', data: PNG });
    assert.deepEqual((await repo.list(alice)).map((x) => x.id), [a.id]);
    await repo.purgeStaged(alice, new Date(Date.now() + 60_000).toISOString());
    assert.deepEqual(await repo.list(alice), []);
    await assert.rejects(repo.add(alice, { name: 'x.txt', mime: 'text/plain', data: PNG }), /check|violates/i);
    await assert.rejects(repo.add(alice, { name: 'big.png', mime: 'image/png', data: new Uint8Array(5 * 1024 * 1024 + 1) }), /check|violates/i);
  });

  it('works through the service: a screenshot added to a task is handed to a coding agent as a file with the right type', async () => {
    const db = new Database(appPool);
    const svc = new AttachmentService(scopedAttachmentRepo(db));
    const task = await scopedTaskRepo(db).insert(alice, { title: 'Another', status: 'open', priority: 'normal', recurrence: 'none', source: 'user', confirmed: true } as never);
    await svc.add(alice, { name: 'shot.png', dataBase64: Buffer.from(PNG).toString('base64'), taskId: task });
    const files = await svc.taskFiles(alice, task);
    assert.deepEqual(files.map((f) => [f.name, f.mime, [...f.data]]), [['shot.png', 'image/png', [...PNG]]]);
  });
});
