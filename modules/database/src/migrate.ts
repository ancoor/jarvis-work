/**
 * Plain SQL migration runner: applies NNNN_*.sql files from one or more
 * directories, merged by version, in order, recording each in schema_migrations.
 * No ORM, no magic. Versions are one shared counter across the directories
 * (one directory per set under infrastructure/database/migrations); a version
 * that appears twice is an error.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Queryable } from './queryable.ts';
import { MIGRATION_SETS, MIGRATIONS_ROOT } from './migration-sets.ts';

export interface MigrationFile { version: number; name: string; path: string }

async function listDir(dir: string): Promise<MigrationFile[]> {
  const files = (await readdir(dir)).filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.endsWith('.down.sql')).sort();
  return files.map((f) => ({ version: Number(f.slice(0, 4)), name: f.slice(5, -4), path: join(dir, f) }));
}

/**
 * Compatibility: the migrations ROOT (no .sql files of its own, only the set
 * folders) stands for the default MIGRATION_SETS. Callers should pass an
 * explicit list; this keeps older callers working until they are switched.
 */
async function expand(dir: string): Promise<string[]> {
  if (resolve(dir) !== resolve(MIGRATIONS_ROOT)) return [dir];
  const present: string[] = [];
  for (const d of MIGRATION_SETS) { try { await readdir(d); present.push(d); } catch { /* set absent (work edition) */ } }
  return present;
}

export async function listMigrations(dirs: string | readonly string[]): Promise<MigrationFile[]> {
  const given = typeof dirs === 'string' ? [dirs] : dirs;
  const all: MigrationFile[] = [];
  for (const g of given) for (const d of await expand(g)) all.push(...await listDir(d));
  all.sort((a, b) => a.version - b.version);
  for (let i = 1; i < all.length; i++) {
    if (all[i]!.version === all[i - 1]!.version) throw new Error(`duplicate migration version ${all[i]!.version}: ${all[i - 1]!.path} and ${all[i]!.path}`);
  }
  return all;
}

export async function applyMigrations(q: Queryable, dirs: string | readonly string[], log: (msg: string) => void = () => {}): Promise<number[]> {
  await q.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
  const applied = new Set((await q.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
  const done: number[] = [];
  for (const m of await listMigrations(dirs)) {
    if (applied.has(m.version)) continue;
    log(`applying ${m.version} ${m.name}`);
    const sql = await readFile(m.path, 'utf8');
    await q.query(sql);
    await q.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [m.version, m.name]);
    done.push(m.version);
  }
  return done;
}
