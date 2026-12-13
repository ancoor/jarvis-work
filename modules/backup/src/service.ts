/**
 * Backup service (spec Module 21). A backup is one encrypted file holding a database dump and the
 * blob store. Where the database dump comes from, and how a dump is tested, are injected: the API
 * uses the Postgres container's own `pg_dump` / `pg_restore`, tests use fakes.
 */
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { BackupError, open, seal } from './archive.ts';
import type { Entry, Manifest } from './archive.ts';
import { DEFAULT_RETENTION, toDelete } from './retention.ts';
import type { Retention } from './retention.ts';

export const DB_ENTRY = 'database.dump';
const BLOB_PREFIX = 'blobs/';
const FILE_RE = /^jarvis-(\d{8})-(\d{6})\.jbk$/;
/** One backup is held in memory while it is built; refuse anything that would not fit comfortably. */
export const MAX_BYTES = 1_500_000_000;

export interface BackupDeps {
  /** A custom-format Postgres dump of the whole database. */
  dumpDatabase(): Promise<Buffer>;
  /** Restore a dump into a throwaway database, check it, and drop it. Returns how many tables it found. */
  testRestore(dump: Buffer): Promise<{ tables: number }>;
  /** 32-byte key from `backupKeyFrom`. */
  key(): Promise<Buffer>;
  /** Folder holding the blob store, or undefined when there are no files yet. */
  blobDir?: string;
  now?: () => Date;
}

export interface BackupInfo {
  name: string;
  at: string;
  bytes: number;
}

async function readTree(root: string, dir = root): Promise<Entry[]> {
  const out: Entry[] = [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return out;
  }
  for (const n of names.sort()) {
    const p = join(dir, n);
    const s = await stat(p);
    if (s.isDirectory()) out.push(...(await readTree(root, p)));
    else if (s.isFile() && !/\.tmp(-\d+)?$/.test(n)) out.push({ name: BLOB_PREFIX + relative(root, p).split(sep).join('/'), data: await readFile(p) });
  }
  return out;
}

const stamp = (d: Date): string => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');
function parseName(name: string): Date | undefined {
  const m = FILE_RE.exec(name);
  if (!m) return undefined;
  const [, d, t] = m as unknown as [string, string, string];
  return new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`);
}

export class BackupService {
  readonly #d: BackupDeps;
  constructor(deps: BackupDeps) {
    this.#d = deps;
  }

  #now(): Date {
    return (this.#d.now ?? (() => new Date()))();
  }

  /** Write a backup into the destination folder, then apply the retention policy. */
  async run(destination: string, retention: Retention = DEFAULT_RETENTION): Promise<BackupInfo & { pruned: string[] }> {
    const at = this.#now();
    const dump = await this.#d.dumpDatabase();
    const entries: Entry[] = [{ name: DB_ENTRY, data: dump }, ...(this.#d.blobDir ? await readTree(this.#d.blobDir) : [])];
    if (entries.reduce((n, e) => n + e.data.length, 0) > MAX_BYTES) throw new BackupError('Your data is too large for a single backup file (over 1.5 GB). Remove large files or ask for the incremental backup option.');
    const file = seal(entries, await this.#d.key(), at);

    await mkdir(destination, { recursive: true });
    const name = `jarvis-${stamp(at)}.jbk`;
    // Write under a temp name, then rename, so a half-written backup never looks complete.
    const tmp = join(destination, `${name}.tmp`);
    await writeFile(tmp, file);
    await rename(tmp, join(destination, name));

    const pruned = await this.prune(destination, retention);
    return { name, at: at.toISOString(), bytes: file.length, pruned };
  }

  async list(destination: string): Promise<BackupInfo[]> {
    let names: string[];
    try {
      names = await readdir(destination);
    } catch {
      return [];
    }
    const out: BackupInfo[] = [];
    for (const n of names) {
      const at = parseName(n);
      if (at) out.push({ name: n, at: at.toISOString(), bytes: (await stat(join(destination, n))).size });
    }
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }

  async prune(destination: string, retention: Retention = DEFAULT_RETENTION): Promise<string[]> {
    const items = (await this.list(destination)).map((b) => ({ name: b.name, at: new Date(b.at) }));
    const gone = toDelete(items, retention);
    for (const n of gone) await rm(join(destination, n), { force: true });
    return gone;
  }

  /** Open a backup with the key and prove its database dump restores. The monthly check calls this. */
  async verify(destination: string, name: string, key?: Buffer): Promise<{ manifest: Manifest; tables: number; blobs: number }> {
    if (!FILE_RE.test(name)) throw new BackupError('That is not a backup file name.');
    const { manifest, entries } = open(await readFile(join(destination, name)), key ?? (await this.#d.key()));
    const dump = entries.find((e) => e.name === DB_ENTRY);
    if (!dump) throw new BackupError('The backup has no database in it.');
    const { tables } = await this.#d.testRestore(dump.data);
    if (tables === 0) throw new BackupError('The database in this backup restored empty.');
    return { manifest, tables, blobs: entries.filter((e) => e.name.startsWith(BLOB_PREFIX)).length };
  }

  /** Restore blob files from a backup into a folder (the database restore is run by the owner with `pg_restore`). */
  async extract(destination: string, name: string, into: string, key?: Buffer): Promise<{ dumpPath: string; blobs: number }> {
    if (!FILE_RE.test(name)) throw new BackupError('That is not a backup file name.');
    const { entries } = open(await readFile(join(destination, name)), key ?? (await this.#d.key()));
    await mkdir(into, { recursive: true });
    let blobs = 0;
    for (const e of entries) {
      const rel = e.name === DB_ENTRY ? DB_ENTRY : e.name;
      if (rel.split('/').includes('..') || rel.startsWith('/')) throw new BackupError('The backup contains an unsafe file name.');
      const target = join(into, ...rel.split('/'));
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, e.data);
      if (e.name.startsWith(BLOB_PREFIX)) blobs++;
    }
    return { dumpPath: join(into, DB_ENTRY), blobs };
  }
}

/** True when the newest backup is older than `maxAgeMs` (or there is none). */
export async function isDue(service: BackupService, destination: string, now: Date, maxAgeMs = 24 * 3_600_000): Promise<boolean> {
  const newest = (await service.list(destination))[0];
  return !newest || now.getTime() - new Date(newest.at).getTime() >= maxAgeMs;
}
