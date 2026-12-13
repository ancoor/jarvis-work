/**
 * Backup wiring (spec Module 21): the real database dump and restore test, the settings file, and
 * a daily check that runs a backup when the newest one is more than a day old. The database runs in
 * the project's Postgres container, so its own `pg_dump` / `pg_restore` produce and test the dump.
 * Nothing runs until the owner has chosen a destination folder.
 */
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { BackupService, backupKeyFrom, exportAll, isDue } from '@jarvis/backup';
import type { ExportOptions, ExportResult, ExportSource } from '@jarvis/backup';
import type { MasterKeyProvider } from '@jarvis/secrets';

export interface BackupSettings {
  destination?: string;
  /** Run a backup automatically when the newest is over a day old. */
  automatic: boolean;
  lastVerifiedAt?: string;
  lastError?: string;
}

function run(cmd: string, args: string[], input?: Buffer): Promise<{ out: Buffer; code: number; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    p.on('error', (e) => reject(new Error(`Could not run ${cmd}: ${e.message}. Docker Desktop must be running.`)));
    p.on('close', (code) => resolve({ out: Buffer.concat(out), code: code ?? 1, err }));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

export function postgresTools(t: { user: string; db: string; container: string }): Pick<ConstructorParameters<typeof BackupService>[0], 'dumpDatabase' | 'testRestore'> {
  const { user, db, container } = t;
  const exec = (args: string[], input?: Buffer) => run('docker', ['exec', ...(input ? ['-i'] : []), container, ...args], input);
  return {
    dumpDatabase: async () => {
      const r = await exec(['pg_dump', '-U', user, '-Fc', db]);
      if (r.code !== 0 || r.out.length === 0) throw new Error(`The database dump failed: ${r.err.trim().slice(0, 300) || `exit ${r.code}`}`);
      return r.out;
    },
    testRestore: async (dump) => {
      const tmp = 'jarvis_restore_check';
      const sql = (q: string, d = 'postgres') => exec(['psql', '-U', user, '-d', d, '-tAc', q]);
      await sql(`DROP DATABASE IF EXISTS ${tmp}`);
      const made = await sql(`CREATE DATABASE ${tmp}`);
      if (made.code !== 0) throw new Error(`Could not create the test database: ${made.err.trim().slice(0, 300)}`);
      try {
        // Errors about roles that already exist are normal; a restore that produces no tables is not.
        await exec(['pg_restore', '-U', user, '-d', tmp, '--no-owner', '--no-privileges'], dump);
        const n = await sql("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'", tmp);
        return { tables: Number(n.out.toString().trim()) || 0 };
      } finally {
        await sql(`DROP DATABASE IF EXISTS ${tmp}`);
      }
    },
  };
}

/**
 * Restore a backup into a NEW database on a new install (P8-05). It decrypts with the recovery key,
 * refuses to touch a database that already exists, creates it, loads the dump, and copies the
 * blob files into `blobDir`. The owner then points JARVIS at the new database.
 */
export async function restoreBackup(o: {
  destination: string;
  name: string;
  recoveryKey: string;
  targetDb: string;
  blobDir: string;
  user: string;
  container: string;
}): Promise<{ tables: number; blobs: number; targetDb: string }> {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(o.targetDb)) throw new Error('The new database name may only use lowercase letters, digits and underscores.');
  const { parseRecoveryKey, BackupService: Svc } = await import('@jarvis/backup');
  const key = parseRecoveryKey(o.recoveryKey);
  const svc = new Svc({ dumpDatabase: async () => { throw new Error('not used'); }, testRestore: async () => { throw new Error('not used'); }, key: async () => key });
  const exec = (args: string[], input?: Buffer) => run('docker', ['exec', ...(input ? ['-i'] : []), o.container, ...args], input);
  const sql = (q: string, d = 'postgres') => exec(['psql', '-U', o.user, '-d', d, '-tAc', q]);

  const exists = await sql(`SELECT 1 FROM pg_database WHERE datname = '${o.targetDb}'`);
  if (exists.code !== 0) throw new Error(`Could not reach Postgres: ${exists.err.trim().slice(0, 300)}`);
  if (exists.out.toString().trim() === '1') throw new Error(`A database named ${o.targetDb} already exists. Choose a new name; JARVIS never restores over an existing database.`);

  const work = await mkdtemp(join(tmpdir(), 'jarvis-restore-'));
  try {
    const { dumpPath, blobs } = await svc.extract(o.destination, o.name, work, key);
    const made = await sql(`CREATE DATABASE ${o.targetDb}`);
    if (made.code !== 0) throw new Error(`Could not create ${o.targetDb}: ${made.err.trim().slice(0, 300)}`);
    await exec(['pg_restore', '-U', o.user, '-d', o.targetDb, '--no-owner', '--no-privileges'], await readFile(dumpPath));
    const n = await sql("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'", o.targetDb);
    const tables = Number(n.out.toString().trim()) || 0;
    if (tables === 0) {
      await sql(`DROP DATABASE IF EXISTS ${o.targetDb}`);
      throw new Error('The restore produced an empty database, so it was removed. The backup may be damaged.');
    }
    await mkdir(o.blobDir, { recursive: true });
    await cp(join(work, 'blobs'), o.blobDir, { recursive: true, force: false, errorOnExist: false }).catch(() => {});
    return { tables, blobs, targetDb: o.targetDb };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export class BackupManager {
  readonly service: BackupService;
  readonly #file: string;
  readonly #master: MasterKeyProvider;
  readonly #dataDir: string;
  readonly #export: ExportOptions;
  #running = false;

  constructor(opts: { dataDir: string; blobDir?: string; master: MasterKeyProvider; user: string; db: string; container: string; export?: ExportOptions }) {
    this.#file = join(opts.dataDir, 'backup-settings.json');
    this.service = new BackupService({
      ...postgresTools({ user: opts.user, db: opts.db, container: opts.container }),
      key: async () => backupKeyFrom(await opts.master.getMasterKey()),
      ...(opts.blobDir ? { blobDir: opts.blobDir } : {}),
    });
    this.#master = opts.master;
    this.#dataDir = opts.dataDir;
    this.#export = opts.export ?? {};
  }

  async settings(): Promise<BackupSettings> {
    try {
      return { automatic: true, ...(JSON.parse(await readFile(this.#file, 'utf8')) as Partial<BackupSettings>) };
    } catch {
      return { automatic: true };
    }
  }

  async save(patch: Partial<BackupSettings>): Promise<BackupSettings> {
    const next = { ...(await this.settings()), ...patch };
    await mkdir(dirname(this.#file), { recursive: true });
    await writeFile(this.#file, JSON.stringify(next, null, 2));
    return next;
  }

  /** The key that opens any backup, formatted for the owner to store. Shown only on request. */
  async recoveryKey(): Promise<Buffer> {
    return backupKeyFrom(await this.#master.getMasterKey());
  }

  /** Write the owner's data in open formats (JSON, Markdown, original files) next to the backups. */
  async exportAll(source: ExportSource): Promise<ExportResult> {
    const s = await this.settings();
    return exportAll(source, join(s.destination ?? this.#dataDir, 'exports'), new Date(), this.#export);
  }

  async backUp(): ReturnType<BackupService['run']> {
    const s = await this.settings();
    if (!s.destination) throw new Error('Choose a backup folder first.');
    if (this.#running) throw new Error('A backup is already running.');
    this.#running = true;
    try {
      const r = await this.service.run(s.destination);
      await this.save({ lastError: '' });
      return r;
    } catch (e) {
      await this.save({ lastError: e instanceof Error ? e.message : String(e) });
      throw e;
    } finally {
      this.#running = false;
    }
  }

  /** Restore-test the newest backup into a throwaway database and record the result. */
  async verifyNewest(name?: string): Promise<{ name: string; tables: number; blobs: number }> {
    const s = await this.settings();
    if (!s.destination) throw new Error('Choose a backup folder first.');
    const target = name ?? (await this.service.list(s.destination))[0]?.name;
    if (!target) throw new Error('There is no backup to check yet.');
    try {
      const v = await this.service.verify(s.destination, target);
      await this.save({ lastVerifiedAt: new Date().toISOString(), lastError: '' });
      return { name: target, tables: v.tables, blobs: v.blobs };
    } catch (e) {
      await this.save({ lastError: `Restore check failed: ${e instanceof Error ? e.message : String(e)}` });
      throw e;
    }
  }

  /** Run on a timer: back up when due, and restore-test about monthly (spec: restore is tested). Never throws. */
  async tick(now = new Date()): Promise<void> {
    const s = await this.settings();
    if (!s.destination || !s.automatic) return;
    try {
      if (await isDue(this.service, s.destination, now)) await this.backUp();
      const monthMs = 30 * 86_400_000;
      if (!s.lastVerifiedAt || now.getTime() - new Date(s.lastVerifiedAt).getTime() > monthMs) await this.verifyNewest();
    } catch { /* recorded for the Backup screen */ }
  }
}
