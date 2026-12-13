import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, listMigrations } from '../src/migrate.ts';
import type { Queryable } from '../src/queryable.ts';

async function dirWith(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'jarvis-mig-'));
  for (const [n, c] of Object.entries(files)) await writeFile(join(dir, n), c);
  return dir;
}

function fakeDb(applied: number[]) {
  const log: string[] = [];
  const q: Queryable = {
    async query<R>(text: string, params?: readonly unknown[]) {
      log.push(params ? `${text} ${JSON.stringify(params)}` : text);
      if (text.startsWith('SELECT version')) return { rows: applied.map((v) => ({ version: v })) as R[], rowCount: applied.length };
      return { rows: [] as R[], rowCount: 0 };
    },
  };
  return { q, log };
}

describe('migrations', () => {
  it('lists up migrations in version order and ignores down files', async () => {
    const dir = await dirWith({ '0002_b.sql': '', '0001_a.sql': '', '0001_a.down.sql': '', 'notes.md': '' });
    const list = await listMigrations(dir);
    assert.deepEqual(list.map((m) => [m.version, m.name]), [[1, 'a'], [2, 'b']]);
  });

  it('applies only pending migrations and records each', async () => {
    const dir = await dirWith({ '0001_a.sql': 'CREATE TABLE a();', '0002_b.sql': 'CREATE TABLE b();' });
    const { q, log } = fakeDb([1]);
    const done = await applyMigrations(q, dir);
    assert.deepEqual(done, [2]);
    assert.ok(log.some((l) => l === 'CREATE TABLE b();'));
    assert.ok(!log.some((l) => l === 'CREATE TABLE a();'));
    assert.ok(log.some((l) => l.startsWith('INSERT INTO schema_migrations') && l.includes('[2,"b"]')));
  });
});

describe('0001_foundation.sql', () => {
  it('enables and forces RLS on every user-scoped table it creates', async () => {
    const { readFile } = await import('node:fs/promises');
    const sql = await readFile(new URL('../../../infrastructure/database/migrations/core/0001_foundation.sql', import.meta.url), 'utf8');
    const created = [...sql.matchAll(/CREATE TABLE (\w+) \(/g)].map((m) => m[1]!);
    const rlsBlock = sql.slice(sql.indexOf('FOREACH t IN ARRAY'), sql.indexOf('END LOOP'));
    for (const t of created) {
      if (t === 'provider_catalog') continue; // static, not user-scoped
      assert.ok(rlsBlock.includes(`'${t}'`), `${t} must be in the RLS list`);
      assert.ok(t === 'users' || new RegExp(`CREATE TABLE ${t} \\([^;]*user_id\\s+uuid (NOT NULL|PRIMARY KEY)`, 's').test(sql), `${t} must carry user_id`);
    }
    assert.ok(sql.includes('FORCE ROW LEVEL SECURITY'));
  });

  it('defaults primary keys to time-ordered UUIDv7', async () => {
    const { readFile } = await import('node:fs/promises');
    const sql = await readFile(new URL('../../../infrastructure/database/migrations/core/0001_foundation.sql', import.meta.url), 'utf8');
    const pks = [...sql.matchAll(/id\s+uuid PRIMARY KEY DEFAULT (\w+)\(\)/g)].map((m) => m[1]);
    assert.ok(pks.length >= 10);
    assert.ok(pks.every((p) => p === 'jarvis_uuidv7'));
  });
});

describe('migration sets', () => {
  it('merges several directories by version and rejects a duplicate version', async () => {
    const a = await dirWith({ '0001_a.sql': '', '0003_c.sql': '' });
    const b = await dirWith({ '0002_b.sql': '' });
    assert.deepEqual((await listMigrations([a, b])).map((m) => m.version), [1, 2, 3]);
    const c = await dirWith({ '0003_dup.sql': '' });
    await assert.rejects(listMigrations([a, c]), /duplicate migration version 3/);
  });
});
