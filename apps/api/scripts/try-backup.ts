/**
 * Manual end-to-end check of backup and restore against the dev database in Docker:
 *   node --experimental-strip-types apps/api/scripts/try-backup.ts [destination-folder]
 * Takes a real pg_dump, encrypts it, restores it into a throwaway database and counts the tables.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { MemoryMasterKeyProvider } from '@jarvis/secrets';
import { BackupManager } from '../src/backup-wiring.ts';

const dest = process.argv[2] ?? (await mkdtemp(join(tmpdir(), 'jarvis-backup-')));
const dataDir = await mkdtemp(join(tmpdir(), 'jarvis-data-'));
const m = new BackupManager({ dataDir, master: new MemoryMasterKeyProvider(randomBytes(32)), user: 'postgres', db: 'jarvis', container: 'jarvis-postgres-1' });
await m.save({ destination: dest });

let t = Date.now();
const b = await m.backUp();
console.log(`backup  ${b.name}  ${(b.bytes / 1024).toFixed(0)} KiB  in ${Date.now() - t} ms`);
t = Date.now();
const v = await m.verifyNewest();
console.log(`restore test: ${v.tables} tables restored into a throwaway database in ${Date.now() - t} ms, ${v.blobs} blob files`);
console.log('settings', JSON.stringify(await m.settings()));
