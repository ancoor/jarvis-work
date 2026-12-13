/** Migration 0019 + the research repository on real PostgreSQL: reports round-trip and stay owner-isolated. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { StoredReport } from '@jarvis/research';
import { Database } from '../../src/session.ts';
import { applyMigrations } from '../../src/migrate.ts';
import { UserRepository } from '../../src/repositories/core.ts';
import { scopedResearchRepo } from '../../src/repositories/research.ts';
import { MIGRATION_SETS } from '../../src/migration-sets.ts';

const url = process.env['JARVIS_TEST_DATABASE_URL'];
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

describe('research (integration)', { skip: !url && 'JARVIS_TEST_DATABASE_URL not set' }, () => {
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

  it('saves, lists, reads and deletes a report, and hides it from other owners', async () => {
    const repo = scopedResearchRepo(new Database(appPool));
    const saved = await repo.save(alice, {
      question: 'How much is Pro?',
      report: { summary: 'S', claims: [{ kind: 'verified', text: 'c', sourceIds: ['s1'], quote: 'The Pro plan costs $20' }], gaps: ['g'] },
      sources: [{ id: 's1', url: 'https://a.test', title: 'A', excerpt: 'x' }],
      failures: [{ url: 'https://b.test', reason: 'answered 500' }],
      modelId: 'm1',
    });
    const back = (await repo.get(alice, saved.id)) as StoredReport;
    assert.equal(back.report.claims[0]!.kind, 'verified');
    assert.deepEqual(back.failures, [{ url: 'https://b.test', reason: 'answered 500' }]);
    assert.deepEqual((await repo.list(alice)).map((r) => r.question), ['How much is Pro?']);
    assert.equal(await repo.get(bob, saved.id), undefined);
    assert.equal((await repo.list(bob)).length, 0);
    assert.equal(await repo.remove(bob, saved.id), false);
    assert.equal(await repo.get(alice, 'not-a-uuid'), undefined);
    assert.equal(await repo.remove(alice, saved.id), true);
    assert.equal(await repo.get(alice, saved.id), undefined);
  });
});
